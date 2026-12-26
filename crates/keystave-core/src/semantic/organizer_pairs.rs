//! Second-pass candidate discovery, entirely local. Input texts are graph
//! points, not raw source files. A candidate is never evidence for an edge.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::path::Path;

use super::{load_semantic_config, vectors_db_path, VECTORS_DB_FILE};
use crate::vault::OrganizerContextNode;
use crate::{GraphDb, Result};

mod vectors;

/// Ordered pairs to judge. The first node is writable. When both are
/// writable, either direction can be proposed by the linking pass.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct OrganizerPairs {
    pub pairs: Vec<(String, String)>,
    /// For each long endpoint, the body byte range matched to each partner.
    /// Keys are directional so a caller may reorder or revisit existing edges.
    pub evidence: BTreeMap<String, BTreeMap<String, Range<usize>>>,
    /// Current main-branch case nodes indexed, and total in scope.
    pub vectors: Option<(usize, usize)>,
}

/// Cheap wake-up key for a delayed background sync. Never store the URL
/// or other embedding settings directly in the project's queue.
pub fn organizer_vector_stamp(project_root: &Path, ks_home: &Path) -> Option<String> {
    let cfg = load_semantic_config(ks_home, Some(project_root));
    if !cfg.enabled {
        return None;
    }
    let mut hash = blake3::Hasher::new();
    hash.update(cfg.model_key().as_bytes());
    hash.update(&cfg.min_score.to_le_bytes());
    hash.update(&cfg.top_k.to_le_bytes());
    hash.update(&[u8::from(cfg.auto_index)]);
    let db = vectors_db_path(project_root);
    for path in [
        db.clone(),
        db.with_file_name(format!("{VECTORS_DB_FILE}-wal")),
    ] {
        if let Ok(meta) = path.metadata() {
            hash.update(&meta.len().to_le_bytes());
            if let Ok(elapsed) = meta.modified().and_then(|t| {
                t.duration_since(std::time::UNIX_EPOCH)
                    .map_err(std::io::Error::other)
            }) {
                hash.update(&elapsed.as_nanos().to_le_bytes());
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                hash.update(&meta.ino().to_le_bytes());
                hash.update(&meta.ctime_nsec().to_le_bytes());
            }
        }
    }
    Some(hash.finalize().to_hex().to_string())
}

type Pair = (usize, usize);

fn pair(a: usize, b: usize) -> Pair {
    (a.min(b), a.max(b))
}

struct Catalog<'a> {
    points: Vec<&'a OrganizerContextNode>,
    by_id: HashMap<&'a str, usize>,
    sources: Vec<Vec<&'a str>>,
    connected: HashSet<Pair>,
    templates: Vec<Option<usize>>,
    bodies: Vec<blake3::Hash>,
}

impl<'a> Catalog<'a> {
    fn new(nodes: &'a [OrganizerContextNode]) -> Self {
        let mut points = nodes.iter().collect::<Vec<_>>();
        // Generated IDs differ across fresh imports. Break score ties by
        // content before paths or IDs, never by the queue's arrival order.
        points.sort_unstable_by(|a, b| {
            (&a.content, &a.kind, &a.sources, &a.id).cmp(&(&b.content, &b.kind, &b.sources, &b.id))
        });
        let by_id: HashMap<_, _> = points
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.as_str(), i))
            .collect();
        let mut connected = HashSet::new();
        let mut sources = Vec::with_capacity(points.len());
        for (i, node) in points.iter().enumerate() {
            for edge in &node.edges {
                if let Some(&j) = by_id.get(edge.target.as_str()) {
                    connected.insert(pair(i, j));
                }
            }
            sources.push(
                node.sources
                    .iter()
                    .map(|s| {
                        let path = s.split(" \"").next().unwrap_or(s);
                        path.split('#').next().unwrap_or(path)
                    })
                    .collect(),
            );
        }
        let (bodies, templates) = repeated_templates(&points);
        Self {
            points,
            by_id,
            sources,
            connected,
            templates,
            bodies,
        }
    }

    fn eligible(&self, (a, b): Pair) -> bool {
        a != b
            && (self.points[a].owned || self.points[b].owned)
            && !self.sources[a].iter().any(|s| self.sources[b].contains(s))
    }
}

/// Find substantial boilerplate without a quadratic fuzzy comparison. A
/// recurring prefix or suffix must span at least half the normalized point.
/// Keep the individual points and aliases intact for lexical matching.
fn repeated_templates(points: &[&OrganizerContextNode]) -> (Vec<blake3::Hash>, Vec<Option<usize>>) {
    let mut bodies = Vec::with_capacity(points.len());
    let mut anchors = Vec::with_capacity(points.len());
    let mut counts = HashMap::new();
    for node in points {
        let body: String = node
            .content
            .chars()
            .filter(|c| c.is_alphabetic())
            .flat_map(char::to_lowercase)
            .collect();
        let digest = blake3::hash(body.as_bytes());
        bodies.push(digest);
        let width = body.chars().count().div_ceil(2).max(10);
        let prefix = body
            .char_indices()
            .nth(width)
            .map_or(digest, |(end, _)| blake3::hash(&body.as_bytes()[..end]));
        let suffix = body
            .char_indices()
            .nth_back(width)
            .map_or(digest, |(start, c)| {
                blake3::hash(&body.as_bytes()[start + c.len_utf8()..])
            });
        anchors.push((prefix, suffix));
        *counts.entry(prefix).or_insert(0usize) += 1;
        if prefix != suffix {
            *counts.entry(suffix).or_insert(0usize) += 1;
        }
    }
    let mut groups = HashMap::new();
    let templates = anchors
        .into_iter()
        .enumerate()
        .map(|(i, (a, b))| {
            let key = if counts[&a] > counts[&b] { a } else { b };
            (counts[&key] >= 5).then(|| *groups.entry(key).or_insert(i))
        })
        .collect();
    (bodies, templates)
}

/// No authorizations are inferred from the project on disk. The host owns
/// the supplied writable mask, and only saved plugin consent enables vectors.
/// The host identifies reviewed pairs by unordered IDs to avoid feeding
/// previous review output back into retrieval.
pub fn organizer_pairs(
    project_root: &Path,
    ks_home: &Path,
    nodes: &[OrganizerContextNode],
    hints: &BTreeMap<String, Vec<String>>,
    already_reviewed: impl Fn(&str, &str) -> bool,
) -> Result<OrganizerPairs> {
    let catalog = Catalog::new(nodes);
    let cfg = load_semantic_config(ks_home, Some(project_root));
    // Only the existing graph cache is opened. Embedding source Markdown
    // remains separately gated at the point of transmission.
    let index = cfg.enabled.then(|| {
        // A missing, incompatible or locked cache can never block lexical
        // linking. No network requests or synchronous rebuilds in this path.
        vectors::plugin(project_root, &cfg, &catalog).unwrap_or_default()
    });
    discover(project_root, &catalog, hints, already_reviewed, index)
}

/// Supplement ordinary discovery with already-current multi-window unit vectors
/// supplied by the host. No project secrets, provider configuration or network needed.
pub fn organizer_pairs_local(
    project_root: &Path,
    nodes: &[OrganizerContextNode],
    hints: &BTreeMap<String, Vec<String>>,
    already_reviewed: impl Fn(&str, &str) -> bool,
    vectors: &HashMap<String, Vec<Vec<f32>>>,
) -> Result<OrganizerPairs> {
    organizer_pairs_local_with_spans(
        project_root,
        nodes,
        hints,
        already_reviewed,
        vectors,
        &HashMap::new(),
    )
}

/// As above, with original UTF-8 body ranges aligned with each point's vectors.
pub fn organizer_pairs_local_with_spans(
    project_root: &Path,
    nodes: &[OrganizerContextNode],
    hints: &BTreeMap<String, Vec<String>>,
    already_reviewed: impl Fn(&str, &str) -> bool,
    vectors: &HashMap<String, Vec<Vec<f32>>>,
    spans: &HashMap<String, Vec<Range<usize>>>,
) -> Result<OrganizerPairs> {
    let catalog = Catalog::new(nodes);
    let index = (!vectors.is_empty()).then(|| vectors::local(&catalog, vectors, spans));
    discover(project_root, &catalog, hints, already_reviewed, index)
}

fn discover(
    project_root: &Path,
    catalog: &Catalog<'_>,
    hints: &BTreeMap<String, Vec<String>>,
    already_reviewed: impl Fn(&str, &str) -> bool,
    index: Option<vectors::Index<'_>>,
) -> Result<OrganizerPairs> {
    let scores = terms(project_root, catalog, hints, already_reviewed)?;
    let mut ranked: Vec<_> = scores.into_iter().collect();
    ranked.sort_unstable_by_key(|&(ids, score)| (std::cmp::Reverse(score), ids));
    let mut selected = Vec::new();
    let mut degree = vec![0; catalog.points.len()];
    // Limit topic clusters without a global cap that starves later notes.
    // Existing edges count toward rank so writing a batch doesn't unmask
    // ever weaker suggestions in the next scan.
    for ((a, b), _) in ranked {
        // A frequently cited point can still be the best neighbor of
        // another point, even after its own shortlist has filled up.
        if (!catalog.points[a].owned || degree[a] >= 6)
            && (!catalog.points[b].owned || degree[b] >= 6)
        {
            continue;
        }
        degree[a] += 1;
        degree[b] += 1;
        selected.push((a, b));
    }
    // Rank the channels independently. A delayed index must never displace
    // a lexical match or reset a decision about an unchanged pair.
    let mut found = OrganizerPairs::default();
    found.vectors = index.map(|index| {
        let known: HashSet<_> = selected.iter().copied().collect();
        for ((a, b), spans) in index.supplement(catalog) {
            // Retain the winning windows even when keywords already selected
            // this pair, or the host is revisiting a changed existing edge.
            for (i, j, (start, end)) in [(a, b, spans[0]), (b, a, spans[1])] {
                if start < end {
                    found
                        .evidence
                        .entry(catalog.points[i].id.clone())
                        .or_default()
                        .insert(catalog.points[j].id.clone(), start..end);
                }
            }
            if !known.contains(&(a, b)) {
                selected.push((a, b));
            }
        }
        (index.indexed, catalog.points.len())
    });
    for (a, b) in selected {
        if catalog.connected.contains(&(a, b)) {
            continue;
        }
        let (from, to) = if catalog.points[a].owned {
            (a, b)
        } else {
            (b, a)
        };
        found.pairs.push((
            catalog.points[from].id.clone(),
            catalog.points[to].id.clone(),
        ));
    }
    Ok(found)
}

// Use complete model-provided aliases as high-confidence keys, alongside
// words and overlapping CJK bi/trigrams from the whole body. A short,
// incidental substring should not by itself cost another model call.
// Entity provenance matters for template filtering. Both kinds of
// complete label contribute the same score to the final ranking.
const ALIAS: u32 = 10;
const ENTITY: u32 = 11;

fn tokenize(text: &str, concept_weight: u32, terms: &mut HashMap<String, u32>) {
    let mut word = String::new();
    let mut concept = String::new();
    let mut cjk = [None, None];
    const GENERIC: &[&str] = &[
        "the", "and", "for", "with", "from", "that", "this", "has", "are", "into", "will", "have",
        "must", "should", "would", "not", "was", "when", "our", "about", "update", "notes", "note",
        "project", "review", "status", "meeting", "today", "report", "项目", "计划", "内容",
        "笔记", "记录", "问题", "时间", "今天", "已经", "没有", "一个", "这个", "关于", "进行",
        "需要", "可以", "应该", "相关", "会议", "工作", "更新", "情况", "决定", "用户",
    ];
    let mut put = |token: String, weight: u32| {
        if !token.chars().any(char::is_alphabetic) || GENERIC.contains(&token.as_str()) {
            return;
        }
        let value = terms.entry(token).or_default();
        *value = (*value).max(weight);
    };
    for ch in text.chars().flat_map(char::to_lowercase).chain([' ']) {
        let ch = match ch {
            '！'..='～' => char::from_u32(ch as u32 - 0xfee0).unwrap(),
            c => c,
        };
        if concept_weight > 0 && ch.is_alphanumeric() {
            concept.push(ch);
        }
        let ideograph = matches!(ch as u32, 0x3040..=0x30ff | 0x3400..=0x9fff | 0xac00..=0xd7af | 0xf900..=0xfaff | 0x20000..=0x323af);
        if !ideograph && ch.is_alphanumeric() {
            word.push(ch);
            cjk = [None, None];
            continue;
        }
        let len = word.chars().count();
        if len >= 3 {
            put(std::mem::take(&mut word), if len >= 8 { 6 } else { 3 });
        }
        word.clear();
        if ideograph {
            if let Some(prev) = cjk[1] {
                put(format!("{prev}{ch}"), 2);
                if let Some(first) = cjk[0] {
                    put(format!("{first}{prev}{ch}"), 4);
                }
            }
            cjk = [cjk[1], Some(ch)];
        } else {
            cjk = [None, None];
        }
    }
    if concept_weight > 0 && concept.chars().nth(1).is_some() {
        put(concept, concept_weight);
    }
}

type Scores = HashMap<Pair, u32>;

// Add the singular only to the rare-alias channel. Treating every final
// "s" as a plural in body text would boost unrelated words and identifiers.
fn singular_alias(token: &str) -> Option<&str> {
    let stem = token.strip_suffix('s')?;
    (stem.len() >= 8
        && stem.bytes().all(|c| c.is_ascii_alphabetic())
        && !stem.ends_with(['s', 'u', 'i']))
    .then_some(stem)
}

// Count alias frequency separately from body text. A distinctive word in
// two extracted concepts can occur throughout unrelated imported manuals.
// A pair must share a long term, two non-ASCII clues, or an abbreviation
// that actually appears in uppercase in one of its own source points.
fn recover_aliases(
    catalog: &Catalog<'_>,
    aliases: HashMap<String, Vec<usize>>,
    scores: &mut Scores,
    min_score: u32,
) {
    let mut weak = HashSet::new();
    for (key, posting) in &aliases {
        let (i, j) = match *posting.as_slice() {
            [i, j] => (i, j),
            // Only pair unique variants. A third point using the plural
            // must not displace an exact two-point singular match.
            [i] => {
                let Some(&[j]) = singular_alias(key)
                    .and_then(|stem| aliases.get(stem))
                    .map(Vec::as_slice)
                else {
                    continue;
                };
                pair(i, j)
            }
            _ => continue,
        };
        let ids = (i, j);
        if (catalog.templates[i].is_some() && catalog.templates[j].is_some())
            || catalog.bodies[i] == catalog.bodies[j]
            || !catalog.eligible(ids)
        {
            continue;
        }
        let abbreviation = || {
            if key.len() != 2 || !key.is_ascii() {
                return false;
            }
            let upper = key.to_ascii_uppercase();
            [i, j].iter().any(|&idx| {
                catalog.points[idx]
                    .content
                    .split(|c: char| !c.is_ascii_alphanumeric())
                    .any(|word| word == upper)
            })
        };
        if key.chars().nth(7).is_some() || abbreviation() || (!key.is_ascii() && !weak.insert(ids))
        {
            scores.entry(ids).or_insert(min_score);
        }
    }
}

fn terms(
    project_root: &Path,
    catalog: &Catalog<'_>,
    hints: &BTreeMap<String, Vec<String>>,
    already_reviewed: impl Fn(&str, &str) -> bool,
) -> Result<Scores> {
    let mut entities: HashMap<usize, Vec<String>> = HashMap::new();
    let graph = project_root.join(".keystave/graph.sqlite");
    if graph.is_file() {
        let graph = GraphDb::open_read_only(&graph)?;
        let mut stmt = graph.connection().prepare_cached(
            "SELECT node_id, entity_name FROM node_entities WHERE branch_id='main'",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            if let Some(&idx) = catalog.by_id.get(row.get::<_, String>(0)?.as_str()) {
                entities.entry(idx).or_default().push(row.get(1)?);
            }
        }
    }

    let mut postings: HashMap<String, Vec<(usize, u32)>> = HashMap::new();
    let mut aliases: HashMap<String, Vec<usize>> = HashMap::new();
    let mut adjacent = vec![Vec::new(); catalog.points.len()];
    for (i, node) in catalog.points.iter().enumerate() {
        let mut tokens = HashMap::new();
        for (alias, weight) in hints
            .get(&node.id)
            .into_iter()
            .flatten()
            .map(|alias| (alias, ALIAS))
            .chain(
                entities
                    .get(&i)
                    .into_iter()
                    .flatten()
                    .map(|name| (name, ENTITY)),
            )
        {
            tokenize(alias, weight, &mut tokens);
            // Record short potential abbreviations only for alias recovery.
            // Ordinary postings must still exclude generic two-letter words.
            for term in alias.split(|c: char| !c.is_ascii_alphanumeric()) {
                if term.len() == 2 && term.bytes().all(|c| c.is_ascii_alphabetic()) {
                    tokens.entry(term.to_ascii_lowercase()).or_default();
                }
            }
        }
        for token in tokens.keys() {
            if !token.is_ascii() || token.len() == 2 || token.len() >= 8 {
                let posting = aliases.entry(token.clone()).or_default();
                if posting.len() < 3 {
                    posting.push(i);
                }
            }
        }
        tokens.retain(|_, weight| *weight != 0);
        tokenize(&node.content, 0, &mut tokens);
        for edge in &node.edges {
            // The catalog still knows this pair is connected, but a link
            // produced by review must never become evidence for another
            // review when a file or the embedding cache later changes.
            if already_reviewed(&node.id, &edge.target) {
                continue;
            }
            let Some(&j) = catalog.by_id.get(edge.target.as_str()) else {
                continue;
            };
            if matches!(
                edge.relation.as_str(),
                "causes" | "supports" | "depends_on" | "links"
            ) {
                if catalog.sources[i]
                    .iter()
                    .any(|s| catalog.sources[j].contains(s))
                {
                    adjacent[i].push(j);
                    adjacent[j].push(i);
                }
                // A shared neighbor boosts a weak lexical overlap, but is
                // insufficient for a candidate on its own.
                tokens.insert(format!("#{}", edge.target), 2);
            }
        }
        for (token, weight) in tokens {
            postings.entry(token).or_default().push((i, weight));
        }
    }

    let mut scores: Scores = HashMap::new();
    // A term that occurs in many notes is usually a heading, boilerplate or
    // broad topic. Bound the posting fan-out before enumerating combinations.
    let max_df = (catalog.points.len() / 10).clamp(4, 32);
    for (term, posting) in postings
        .into_iter()
        .filter(|(_, p)| (2..=max_df).contains(&p.len()))
    {
        // A work item shared across several instances of the same template
        // is still evidence. Keep alphanumeric codes, explicit entities and
        // specific compound aliases under the ordinary posting fan-out cap.
        let identifier = !term.starts_with('#') && term.chars().any(char::is_numeric);
        let compound = term.chars().nth(7).is_some();
        let rarity = match posting.len() {
            2 => 4,
            3 => 3,
            _ => 2,
        };
        for (at, &(i, left)) in posting.iter().enumerate() {
            for &(j, right) in &posting[at + 1..] {
                let ids = pair(i, j);
                // Shared fragments of repeated reports become deceptively
                // rare when the user narrows the scope. Ignore weak fragments
                // shared by multiple instances and broad within-template tags.
                // A distinctive two-point clue still contributes normally.
                let weight = left.max(right);
                let protected = identifier || weight == ENTITY || (weight == ALIAS && compound);
                let generic = !protected
                    && ((posting.len() > 2 && weight < 6)
                        || (posting.len() > 4 && catalog.templates[i] == catalog.templates[j]))
                    && catalog.templates[i].is_some()
                    && catalog.templates[j].is_some();
                if !generic && catalog.bodies[i] != catalog.bodies[j] && catalog.eligible(ids) {
                    let total = scores.entry(ids).or_default();
                    *total = total.saturating_add(rarity * weight.min(ALIAS));
                }
            }
        }
    }
    // A note can split a topic and its evidence into two connected points.
    // Combine overlapping clues across one within-note edge. Never create
    // candidates without a direct match, propagate the bonus transitively,
    // or let newly written cross-note edges expand the neighborhood.
    const MIN_SCORE: u32 = 18;
    let mut supported = Vec::new();
    for (&(a, b), &direct) in &scores {
        if direct >= MIN_SCORE {
            continue;
        }
        let related = adjacent[a]
            .iter()
            .map(|&i| pair(i, b))
            .chain(adjacent[b].iter().map(|&j| pair(a, j)));
        if related
            .filter_map(|p| scores.get(&p))
            .any(|&other| direct.max(other) >= 12 && direct.saturating_add(other) >= MIN_SCORE)
        {
            supported.push((a, b));
        }
    }
    scores.retain(|_, score| *score >= MIN_SCORE);
    scores.extend(supported.into_iter().map(|p| (p, MIN_SCORE)));
    recover_aliases(catalog, aliases, &mut scores, MIN_SCORE);
    Ok(scores)
}
