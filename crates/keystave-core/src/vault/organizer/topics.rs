//! Topic labels never name files directly. A checkpoint for a previously
//! extracted point is tied to the document in which its fingerprint was made.
use super::{
    digest, invalid, parse_case_markdown, read_optional, AstNode, CaseMetaPatch,
    OrganizerContextNode, Result, UpsertCaseRequest, UpsertNodeInput, Vault, CASE, MARKER,
};
use std::collections::{BTreeMap, BTreeSet};

fn topic_id(title: &str) -> Result<String> {
    if title.trim().is_empty() || title.chars().count() > 80 || title.chars().any(char::is_control)
    {
        return Err(invalid("invalid topic title"));
    }
    let key = title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    // Keep the filename legible for CJK notes. Separators, punctuation and
    // length truncation must not merge different topics (for example C# and C++).
    let slug = key
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join("-")
        .chars()
        .take(36)
        .collect::<String>();
    let suffix = &digest(key.as_bytes())[..10];
    Ok(format!("topic-{}-{suffix}", slug.trim_end_matches('-')))
}

fn checked_title(id: &str, title: &str) -> bool {
    id == CASE || topic_id(title).is_ok_and(|computed| computed == id)
}

impl Vault {
    /// Only advertise managed destinations. Other documents may inform
    /// extraction via recall, but their titles never grant write access.
    pub fn organizer_topics(&self) -> Result<Vec<String>> {
        Ok(self.organizer_topics_for_context(&[])?.0)
    }

    /// Resolve topic hints from the same validated catalog as the title list.
    /// Only look up the requested mainline IDs, including read-only matches.
    pub fn organizer_topics_for_context(
        &self,
        context: &[OrganizerContextNode],
    ) -> Result<(Vec<String>, BTreeMap<String, String>)> {
        let mut by_case = BTreeMap::<String, Vec<String>>::new();
        if !context.is_empty() {
            let ids: Vec<_> = context.iter().map(|n| n.id.as_str()).collect();
            // Drive primary-key lookups from the bounded input even on large graphs.
            let mut stmt = self.db.connection().prepare_cached(
                "SELECT n.case_id,n.id FROM json_each(?1) ids
                 CROSS JOIN nodes n ON n.id=ids.value AND n.branch_id='main'
                 WHERE n.tier='case'",
            )?;
            let mut rows = stmt.query([serde_json::to_string(&ids)?])?;
            while let Some(row) = rows.next()? {
                by_case.entry(row.get(0)?).or_default().push(row.get(1)?);
            }
        }
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT case_id,title FROM cases WHERE case_id LIKE 'topic-%'
             AND file_path='cases/'||case_id||'.md'
             AND EXISTS (SELECT 1 FROM json_each(tags_json) WHERE value=?1)
             ORDER BY title",
        )?;
        let mut rows = stmt.query([MARKER])?;
        let mut titles = Vec::new();
        let mut hints = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            if checked_title(&id, &title) {
                if let Some(nodes) = by_case.remove(&id) {
                    for node in nodes {
                        hints.insert(node, title.clone());
                    }
                }
                titles.push(title);
            }
        }
        Ok((titles, hints))
    }
}

struct TopicFile {
    title: String,
    before: Option<String>,
}

impl TopicFile {
    fn read(vault: &Vault, id: &str, title: &str) -> Result<(Self, Vec<AstNode>)> {
        if !checked_title(id, title) {
            return Err(invalid("invalid topic destination"));
        }
        let dir = vault.root().join(".keystave/cases");
        if dir.is_symlink() {
            return Err(invalid("symlinked cases directory"));
        }
        let rel = format!("cases/{id}.md");
        let before = read_optional(&vault.mutation_path(&rel)?)?;
        let Some(raw) = &before else {
            return Ok((
                Self {
                    title: title.to_owned(),
                    before,
                },
                Vec::new(),
            ));
        };
        let doc = parse_case_markdown(raw)?;
        let header = doc.frontmatter;
        if header.case_id != id
            || !checked_title(id, &header.title)
            || !header.tags.iter().any(|tag| tag == MARKER)
        {
            return Err(invalid(&format!("{rel} belongs to another document")));
        }
        Ok((
            Self {
                title: header.title,
                before,
            },
            doc.nodes,
        ))
    }
}

#[derive(Default)]
pub(super) struct Cases {
    files: BTreeMap<String, TopicFile>,
    pub records: super::super::mutations::CauseRecords,
    pub nodes: BTreeMap<String, (String, AstNode)>,
    pub adjudicated: BTreeSet<(String, String)>,
    pub dated_events: BTreeMap<String, super::occurrences::Scope>,
    pub witnesses: BTreeMap<(String, String), [String; 2]>,
    /// Verified live citations that differ from the authored locations.
    pub(super) observations: BTreeMap<String, String>,
}

impl Cases {
    pub(super) fn topic_of(&self, id: &str) -> &str {
        let case = &self.nodes[id].0;
        if case == CASE {
            ""
        } else {
            &self.files[case].title
        }
    }

    /// Locate checkpoint IDs in the current index, then verify their actual
    /// document and contents. Never parse the entire library for one job.
    pub fn load<'a>(vault: &Vault, ids: impl Iterator<Item = &'a str>) -> Result<Self> {
        let mut cases = Self::default();
        let ids: BTreeSet<_> = ids.collect();
        if ids.is_empty() {
            return Ok(cases);
        }
        let mut stmt = vault.db.connection().prepare_cached(
            "SELECT DISTINCT c.case_id,c.title FROM nodes n JOIN cases c ON c.case_id=n.case_id
             WHERE n.branch_id='main' AND n.tier='case'
             AND n.id IN (SELECT value FROM json_each(?1))
             AND c.file_path='cases/'||c.case_id||'.md'
             AND EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value=?2)",
        )?;
        let mut rows = stmt.query(rusqlite::params![serde_json::to_string(&ids)?, MARKER])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            if !checked_title(&id, &title) {
                continue;
            }
            let (doc, nodes) = TopicFile::read(vault, &id, &title)?;
            for node in nodes {
                if ids.contains(node.id.as_str()) {
                    cases.nodes.insert(node.id.clone(), (id.clone(), node));
                }
            }
            cases.files.insert(id, doc);
        }
        Ok(cases)
    }

    pub fn include(&mut self, other: Self) -> Result<()> {
        for (id, file) in other.files {
            if self
                .files
                .get(&id)
                .is_some_and(|old| old.before != file.before)
            {
                return Err(invalid("topic changed during evidence check"));
            }
            self.files.insert(id, file);
        }
        self.nodes.extend(other.nodes);
        Ok(())
    }

    pub fn destination(&mut self, vault: &Vault, node: &str, topic: &str) -> Result<String> {
        if let Some((id, _)) = self.nodes.get(node) {
            return Ok(id.clone());
        }
        // Prior agents did not send topic labels.
        let (id, title) = if topic.is_empty() {
            (CASE.to_owned(), "Organized notes")
        } else {
            (topic_id(topic)?, topic.trim())
        };
        if let std::collections::btree_map::Entry::Vacant(place) = self.files.entry(id.clone()) {
            place.insert(TopicFile::read(vault, &id, title)?.0);
        }
        Ok(id)
    }

    pub fn titles(&self, destinations: &BTreeMap<String, String>) -> Vec<String> {
        destinations
            .values()
            .map(|id| self.files[id].title.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }

    pub fn write(
        &mut self,
        vault: &mut Vault,
        updates: BTreeMap<String, Vec<UpsertNodeInput>>,
        allow_replace_edges: bool,
    ) -> Result<Option<String>> {
        let touched: BTreeSet<_> = updates.keys().cloned().collect();
        let needed = self
            .nodes
            .keys()
            .cloned()
            .chain(updates.values().flatten().map(|n| n.id.clone()))
            .collect::<BTreeSet<_>>();
        let mut moved = BTreeSet::new();
        let mut changed = Vec::new();
        for node in updates.values().flatten() {
            let Some((_, old)) = self.nodes.get(&node.id) else {
                continue;
            };
            if old.content != node.content {
                changed.push(&node.id);
            }
            // Removing a duplicate proof can leave a shadow or an opposing
            // verdict in another case. Reconcile it in this write as on open.
            if old.sources != node.sources || self.records.inactive.contains_key(&node.id) {
                if let Some((path, _)) = node.sources.first().and_then(|s| s.rsplit_once('#')) {
                    moved.insert(path.to_owned());
                }
            }
        }
        // Reusing an ID for a revised statement requires rechecking both
        // endpoints and their independent accounts, even on untouched files.
        if !changed.is_empty() {
            let mut query = vault.db.connection().prepare_cached(
                "WITH changed(id) AS MATERIALIZED (SELECT value FROM json_each(?1))
                 SELECT path FROM cause_sources WHERE cause IN changed
                 UNION SELECT path FROM cause_sources WHERE effect IN changed
                 UNION SELECT path FROM cause_points WHERE id IN (
                     SELECT id FROM changed
                     UNION SELECT cause FROM cause_proofs WHERE effect IN changed
                     UNION SELECT effect FROM cause_proofs WHERE cause IN changed)",
            )?;
            let mut rows = query.query([serde_json::to_string(&changed)?])?;
            while let Some(row) = rows.next()? {
                moved.insert(row.get(0)?);
            }
        }
        self.records.proofs = self.proofs(vault, &updates, &mut moved)?;
        let requests = updates.into_iter().map(|(id, nodes)| {
            let doc = &self.files[&id];
            let req = UpsertCaseRequest {
                case_id: id,
                case_meta: doc.before.is_none().then(|| CaseMetaPatch {
                    title: Some(doc.title.clone()),
                    tags: Some(vec![MARKER.into()]),
                    ..Default::default()
                }),
                section_heading: Some("Notes".into()),
                nodes,
                allow_replace_edges,
                ..Default::default()
            };
            (req, doc.before.as_deref())
        });
        let mutation_id = vault.write_organizer_cases(requests, &self.records)?;
        // A freshly signed account already has its current event binding.
        // Seed verification at the explicitly chosen occurrence.
        for (effect, citations) in &self.records.citations {
            for (cause, citation, _) in citations {
                if let Some((path, anchor)) = citation.rsplit_once('#') {
                    moved.insert(path.to_owned());
                    vault.db.connection().prepare_cached(
                        "UPDATE cause_sources SET anchor=?4,binding=stamp WHERE cause=?1 AND effect=?2 AND path=?3",
                    )?.execute([cause.as_str(), effect.as_str(), path, anchor])?;
                }
            }
        }
        vault.sync_causal_sources(&moved.into_iter().collect::<Vec<_>>())?;
        // Fingerprint what was actually persisted, including merged dates
        // and references. An unchanged topic must still match its baseline.
        self.nodes.clear();
        for (id, before) in &self.files {
            let (after, nodes) = TopicFile::read(vault, id, &before.title)?;
            if !touched.contains(id) && after.before != before.before {
                return Err(invalid("organization target changed during verification"));
            }
            for node in nodes {
                if needed.contains(&node.id) {
                    self.nodes.insert(node.id.clone(), (id.clone(), node));
                }
            }
        }
        Ok(mutation_id)
    }
}
