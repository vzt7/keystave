//! Second-pass candidate discovery, entirely local. Input texts are graph
//! points, not raw source files. A candidate is never evidence for an edge.
use std::collections::{BTreeMap, HashMap, HashSet};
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
    /// Current main-branch case nodes indexed, and total in scope.
    pub vectors: Option<(usize, usize)>,
}

/// Cheap wake-up key for a delayed background sync. Never store the URL
/// or other embedding settings directly in the project's queue.
pub fn organizer_vector_stamp(project_root: &Path, ks_home: &Path) -> Option<String> {
    let cfg = load_semantic_config(ks_home, Some(project_root));
    if !cfg.enabled || !cfg.index_sources {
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
        Self {
            points,
            by_id,
            sources,
            connected,
        }
    }

    fn eligible(&self, (a, b): Pair) -> bool {
        a != b
            && (self.points[a].owned || self.points[b].owned)
            && !self.sources[a].iter().any(|s| self.sources[b].contains(s))
    }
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
    let mut scores = terms(project_root, &catalog, hints, already_reviewed)?;
    let cfg = load_semantic_config(ks_home, Some(project_root));
    let vectors = (cfg.enabled && cfg.index_sources).then(|| {
        // A missing, incompatible or locked cache can never block lexical
        // linking. No network requests or synchronous rebuilds in this path.
        vectors::merge(project_root, &cfg, &catalog, &mut scores).unwrap_or((0, nodes.len()))
    });
    let mut ranked: Vec<_> = scores.into_iter().collect();
    ranked.sort_unstable_by_key(|&(ids, score)| (std::cmp::Reverse(score), ids));
    let mut pairs = Vec::new();
    let mut degree = vec![0; nodes.len()];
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
        if catalog.connected.contains(&(a, b)) {
            continue;
        }
        let (from, to) = if catalog.points[a].owned {
            (a, b)
        } else {
            (b, a)
        };
        pairs.push((
            catalog.points[from].id.clone(),
            catalog.points[to].id.clone(),
        ));
    }
    Ok(OrganizerPairs { pairs, vectors })
}

// Use complete model-provided aliases as high-confidence keys, alongside
// words and overlapping CJK bi/trigrams from the whole body. A short,
// incidental substring should not by itself cost another model call.
fn tokenize(text: &str, hint: bool, terms: &mut HashMap<String, u32>) {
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
        if hint && ch.is_alphanumeric() {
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
    if hint && concept.chars().nth(1).is_some() {
        put(concept, 10);
    }
}

type Scores = HashMap<Pair, u32>;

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
    let mut adjacent = vec![Vec::new(); catalog.points.len()];
    let mut templates = Vec::new();
    for (i, node) in catalog.points.iter().enumerate() {
        let mut tokens = HashMap::new();
        tokenize(&node.content, false, &mut tokens);
        for alias in hints
            .get(&node.id)
            .into_iter()
            .flatten()
            .chain(entities.get(&i).into_iter().flatten())
        {
            tokenize(alias, true, &mut tokens);
        }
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
        let body: String = node
            .content
            .chars()
            .filter(|c| c.is_alphabetic())
            .flat_map(char::to_lowercase)
            .collect();
        templates.push(blake3::hash(body.as_bytes()));
        for (token, weight) in tokens {
            postings.entry(token).or_default().push((i, weight));
        }
    }

    let mut scores: Scores = HashMap::new();
    // A term that occurs in many notes is usually a heading, boilerplate or
    // broad topic. Bound the posting fan-out before enumerating combinations.
    let max_df = (catalog.points.len() / 10).clamp(4, 32);
    for posting in postings
        .into_values()
        .filter(|p| (2..=max_df).contains(&p.len()))
    {
        let rarity = match posting.len() {
            2 => 4,
            3 => 3,
            _ => 2,
        };
        for (at, &(i, left)) in posting.iter().enumerate() {
            for &(j, right) in &posting[at + 1..] {
                let ids = pair(i, j);
                if templates[i] != templates[j] && catalog.eligible(ids) {
                    let total = scores.entry(ids).or_default();
                    *total = total.saturating_add(rarity * left.max(right));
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
    Ok(scores)
}
