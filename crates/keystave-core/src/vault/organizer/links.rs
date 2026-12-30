//! Reconcile a batch of cross-document candidates. The model can name only
//! edges. Node fields and the existing edge set always come from Markdown.

mod undo;

use super::{
    digest, fingerprint, invalid, positive_group, read_optional, source_path_guard, AstNode, Cases,
    OrganizerContextNode, OrganizerEdge, OrganizerState, Result, UpsertNodeInput, Vault,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrganizerLink {
    /// The node carrying the Markdown edge, including for causes and supports.
    pub from: String,
    pub target: String,
    pub relation: String,
}

/// A decision remains valid across edge additions, ownership changes and
/// renumbered source lines. Ownership is separately verified at write time.
pub fn organizer_revision(node: &OrganizerContextNode) -> String {
    let mut hash = blake3::Hasher::new();
    // Additional attestations do not change the primary event and cannot
    // create new model work for every neighbor of the same point.
    let primary = if node.id.contains("-org-") {
        1
    } else {
        node.sources.len()
    };
    let paths = node.sources.iter().take(primary).map(|citation| {
        let path = citation
            .split_once(" \"")
            .map_or(citation.as_str(), |(path, _)| path);
        path.rsplit_once("#L").map_or(path, |(source, _)| source)
    });
    for field in [node.id.as_str(), &node.kind, &node.content]
        .into_iter()
        .chain(paths)
    {
        hash.update(&(field.len() as u64).to_le_bytes());
        hash.update(field.as_bytes());
    }
    hash.finalize().to_hex().to_string()
}

pub(super) fn pair(a: &str, b: &str) -> (String, String) {
    if a < b {
        (a.to_owned(), b.to_owned())
    } else {
        (b.to_owned(), a.to_owned())
    }
}

fn owners(states: &BTreeMap<String, OrganizerState>) -> Result<BTreeMap<&str, &str>> {
    let mut owners = BTreeMap::new();
    for (path, state) in states {
        source_path_guard(path)?;
        if state.path() != path {
            return Err(invalid("link checkpoint belongs to a different note"));
        }
        for id in state.fingerprints.keys() {
            if !id.contains("-org-") || owners.insert(id.as_str(), path.as_str()).is_some() {
                return Err(invalid("invalid or ambiguous link owner"));
            }
        }
    }
    Ok(owners)
}

pub(super) fn verified(node: &AstNode, state: &OrganizerState, case: &str) -> Result<bool> {
    Ok(fingerprint(node, state.path(), case)?
        .is_some_and(|hash| state.fingerprints.get(&node.id) == Some(&hash)))
}

impl Vault {
    /// Reuse the signed local observations that made a handoff possible.
    /// Query only nominated points. A cross-note decision must never change
    /// its own evidence or inherit another incident's identical labels.
    pub fn organizer_local_proofs(
        &self,
        points: &BTreeSet<&str>,
    ) -> Result<BTreeMap<(String, String), String>> {
        if points.is_empty() {
            return Ok(BTreeMap::new());
        }
        let mut query = self.db.connection().prepare_cached(
            "SELECT p.cause,p.effect,coalesce(p.bound_lhs,p.lhs),coalesce(p.bound_rhs,p.rhs)
             FROM cause_proofs p
             CROSS JOIN cause_points a ON a.id=p.cause
             CROSS JOIN cause_points b ON b.id=p.effect AND b.path=a.path
             WHERE (p.cause IN (SELECT value FROM json_each(?1))
                    OR p.effect IN (SELECT value FROM json_each(?1)))
               AND p.blocked=0",
        )?;
        let mut rows = query.query([serde_json::to_string(points)?])?;
        let mut out = BTreeMap::new();
        while let Some(r) = rows.next()? {
            let cause: String = r.get(0)?;
            let effect: String = r.get(1)?;
            let left: String = r.get(2)?;
            let right: String = r.get(3)?;
            let stamp = digest(&serde_json::to_vec(&(&cause, &effect, left, right))?);
            out.insert((cause, effect), stamp);
        }
        Ok(out)
    }

    // A changed passage can be on either side of an existing cross-note
    // cause. The other author need not be in this note's recall window.
    pub(super) fn changed_cross_causes(
        &self,
        state: &OrganizerState,
        changed: &BTreeSet<String>,
    ) -> Result<BTreeSet<(String, String)>> {
        let mut pairs = BTreeSet::new();
        if changed.is_empty() {
            return Ok(pairs);
        }
        let mut sql = self.db.connection().prepare_cached(
            "SELECT target_id, source_id FROM organizer_edges
             WHERE branch_id='main' AND polarity='positive' AND relation='CAUSES'
             AND source_id IN (SELECT value FROM json_each(?1))
             UNION ALL SELECT target_id, source_id FROM organizer_edges
             WHERE branch_id='main' AND polarity='positive' AND relation='CAUSES'
             AND target_id IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = sql.query([serde_json::to_string(changed)?])?;
        while let Some(row) = rows.next()? {
            let effect: String = row.get(0)?;
            let cause: String = row.get(1)?;
            if state.fingerprints.contains_key(&effect) != state.fingerprints.contains_key(&cause) {
                pairs.insert((effect, cause));
            }
        }
        Ok(pairs)
    }

    /// Add only the positive Markdown references to this note's verified
    /// nodes. Use each endpoint index directly instead of loading the graph.
    pub(super) fn include_incoming_references(
        &self,
        context: &mut Vec<OrganizerContextNode>,
    ) -> Result<()> {
        let owned: Vec<_> = context.iter().filter(|n| n.owned).map(|n| &n.id).collect();
        if owned.is_empty() {
            return Ok(());
        }
        // Causes and supports are stored from the cited evidence to the
        // conclusion, which is the node carrying the Markdown reference.
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT target_id AS owner, lower(relation) AS kind, source_id AS ref
             FROM organizer_edges WHERE branch_id='main' AND polarity='positive'
               AND relation IN ('CAUSES','SUPPORTS')
               AND source_id IN (SELECT value FROM json_each(?1))
             UNION ALL
             SELECT source_id, lower(relation), target_id
             FROM organizer_edges WHERE branch_id='main' AND polarity='positive'
               AND relation IN ('DEPENDS_ON','LINKS')
               AND target_id IN (SELECT value FROM json_each(?1))
             ORDER BY owner, kind, ref",
        )?;
        let mut rows = stmt.query([serde_json::to_string(&owned)?])?;
        let mut incoming = BTreeMap::<String, Vec<_>>::new();
        while let Some(row) = rows.next()? {
            incoming
                .entry(row.get(0)?)
                .or_default()
                .push(OrganizerEdge {
                    relation: row.get(1)?,
                    target: row.get(2)?,
                });
        }
        for node in context.iter_mut() {
            if let Some(edges) = incoming.remove(&node.id) {
                if !node.owned {
                    node.edges = edges;
                }
            }
        }
        for (id, edges) in incoming {
            if let Some(mut node) = self.organizer_candidate(&id)? {
                node.summarize();
                node.edges = edges;
                context.push(node);
            }
        }
        Ok(())
    }

    /// One SQLite snapshot, with edges in the same direction as the original
    /// Markdown fields. Only the host can mark selected nodes as writable.
    pub fn organizer_graph(&self) -> Result<Vec<OrganizerContextNode>> {
        let mut stmt = self.db.connection().prepare_cached(
            "WITH authored AS (
                SELECT CASE WHEN relation IN ('CAUSES','SUPPORTS') THEN target_id ELSE source_id END AS owner,
                       CASE WHEN relation IN ('CAUSES','SUPPORTS') THEN source_id ELSE target_id END AS ref,
                       lower(relation) AS kind
                FROM edges WHERE branch_id = 'main'
             ), grouped AS (
                 SELECT owner, json_group_array(json_array(kind,ref)) AS items
                 FROM authored GROUP BY owner
             )
             SELECT n.id,n.kind,n.content,n.sources_json,coalesce(g.items,'[]')
             FROM nodes n LEFT JOIN grouped g ON g.owner=n.id
             WHERE n.branch_id='main' AND n.tier='case' AND n.status='active' AND n.is_folded=0
             ORDER BY n.id",
        )?;
        let mut rows = stmt.query([])?;
        let mut nodes = Vec::new();
        while let Some(row) = rows.next()? {
            let edges: Vec<(String, String)> = serde_json::from_str(&row.get::<_, String>(4)?)?;
            nodes.push(OrganizerContextNode {
                id: row.get(0)?,
                kind: row.get(1)?,
                content: row.get(2)?,
                owned: false,
                sources: serde_json::from_str(&row.get::<_, String>(3)?)?,
                edges: edges
                    .into_iter()
                    .map(|(relation, target)| OrganizerEdge { relation, target })
                    .collect(),
            });
        }
        Ok(nodes)
    }

    /// Preflight the organizer's files once, before requesting link
    /// judgments. Source bytes are checked again inside the write transaction.
    pub fn organizer_writable_nodes(
        &self,
        states: &BTreeMap<String, OrganizerState>,
    ) -> Result<BTreeSet<String>> {
        let paths = owners(states)?;
        let cases = Cases::load(self, paths.keys().copied())?;
        let mut writable = BTreeSet::new();
        for (id, (case, node)) in cases.nodes {
            if verified(&node, &states[paths[id.as_str()]], &case)? {
                writable.insert(id);
            }
        }
        Ok(writable)
    }

    /// During ordinary extraction only links on nodes outside the replacement
    /// set survive implicitly. Reserve those pairs before resolving aliases.
    pub(super) fn retained_links(
        &self,
        sources: &BTreeMap<String, String>,
    ) -> Result<BTreeSet<(String, String)>> {
        let ids = serde_json::to_string(&sources.keys().collect::<Vec<_>>())?;
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT source_id,target_id FROM edges WHERE branch_id='main' AND relation='LINKS'
             AND target_id IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = stmt.query([ids])?;
        let mut reserved = BTreeSet::new();
        while let Some(row) = rows.next()? {
            let from: String = row.get(0)?;
            if !sources.contains_key(&from) {
                reserved.insert(pair(&from, &row.get::<_, String>(1)?));
            }
        }
        Ok(reserved)
    }

    pub(super) fn check_link_sources(
        &self,
        states: &BTreeMap<String, OrganizerState>,
    ) -> Result<()> {
        for (path, state) in states {
            let raw = read_optional(&self.mutation_path(path)?)?;
            if !raw.is_some_and(|text| digest(text.as_bytes()) == state.source_digest) {
                return Err(invalid("source changed during link review"));
            }
        }
        Ok(())
    }

    // Reserve both orientations, including links on read-only nodes. Even
    // two accepted proposals in the same batch may refer to the same pair.
    fn linked_pairs(
        &self,
        expected: &BTreeMap<String, String>,
    ) -> Result<BTreeSet<(String, String)>> {
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT source_id,target_id FROM organizer_edges WHERE branch_id='main' AND polarity='positive'
             AND source_id IN (SELECT key FROM json_each(?1))
             AND target_id IN (SELECT key FROM json_each(?1))",
        )?;
        let mut rows = stmt.query([serde_json::to_string(expected)?])?;
        let mut reserved = BTreeSet::new();
        while let Some(row) = rows.next()? {
            reserved.insert(pair(&row.get::<_, String>(0)?, &row.get::<_, String>(1)?));
        }
        Ok(reserved)
    }

    /// The host limits links to the exact candidate pairs on its lease.
    /// Recheck all endpoints here, including those judged unrelated, so a
    /// concurrent revision cannot be recorded as already reviewed.
    pub fn apply_organizer_links(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
    ) -> Result<BTreeMap<String, OrganizerState>> {
        self.reconcile_organizer_links(states, expected, links, &[])
    }

    /// The host supplies the exact old edges from a leased review, never
    /// the model. Replacing or withdrawing them requires the same verified
    /// managed owner and current source as adding a new edge.
    pub fn reconcile_organizer_links(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        retired: &[OrganizerLink],
    ) -> Result<BTreeMap<String, OrganizerState>> {
        self.resolve_organizer_links(states, expected, links, retired, &[])
    }

    /// Decide the exact suspended version in the same transaction as any
    /// replacement links. A normal link lease can never reactivate it.
    pub fn resolve_organizer_links(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        retired: &[OrganizerLink],
        decisions: &[(super::OrganizerCauseReview, bool)],
    ) -> Result<BTreeMap<String, OrganizerState>> {
        self.resolve_batch(states, expected, links, retired, decisions, None)
    }

    /// Only the host can bind a repeated event to a directed continuation.
    /// Its node is included in the lease but never added to the model reply.
    pub fn resolve_organizer_links_with_witnesses(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        retired: &[OrganizerLink],
        decisions: &[(super::OrganizerCauseReview, bool)],
        witnesses: BTreeMap<(String, String), String>,
    ) -> Result<BTreeMap<String, OrganizerState>> {
        self.resolve_batch(states, expected, links, retired, decisions, Some(witnesses))
    }

    fn resolve_batch(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        retired: &[OrganizerLink],
        decisions: &[(super::OrganizerCauseReview, bool)],
        automatic: Option<BTreeMap<(String, String), String>>,
    ) -> Result<BTreeMap<String, OrganizerState>> {
        let manual = automatic.is_none();
        use crate::ast::CauseStatus;
        let paths = owners(states)?;
        self.with_write_batch(|vault| {
            vault.check_link_sources(states)?;
            // A lease names all endpoints, including rejections and read-only
            // targets. Check those documents under the writer lock. Only an
            // external case edit can require a wider rebuild of dependencies.
            let files = {
                let mut stmt = vault.db.connection().prepare_cached(
                    "SELECT DISTINCT c.file_path FROM nodes n JOIN cases c ON c.case_id=n.case_id
                  WHERE n.branch_id='main' AND n.id IN (SELECT key FROM json_each(?1))",
                )?;
                let files = stmt.query_map([serde_json::to_string(expected)?], |r| r.get(0))?;
                files.collect::<rusqlite::Result<Vec<String>>>()?
            };
            let mut edited = false;
            for path in files {
                edited |= vault.sync_file_inner(&vault.mutation_path(&path)?, false)?;
            }
            let mut cases = Cases::load(
                vault,
                expected
                    .keys()
                    .map(String::as_str)
                    .filter(|id| paths.contains_key(*id)),
            )?;
            if edited {
                vault.refresh_all_causes(true)?;
                vault.sync_what_if_branches()?;
            } else {
                let mut sources: Vec<_> = states.keys().cloned().collect();
                // A report can disappear or return before its watcher event.
                // Recheck every citation for the selected pairs under lock.
                for (claim, _) in decisions {
                    if let Some(refs) = cases
                        .nodes
                        .get(&claim.effect)
                        .and_then(|(_, n)| n.cause_sources.get(&claim.cause))
                    {
                        sources.extend(
                            refs.keys().filter_map(|s| {
                                s.rsplit_once('#').map(|(path, _)| path.to_owned())
                            }),
                        );
                    }
                }
                vault.sync_causal_sources(&sources)?;
            }
            cases.bind_witnesses(automatic.unwrap_or_default(), states)?;
            let managed = &cases.nodes;
            for (id, revision) in expected {
                let node = vault
                    .organizer_candidate(id)?
                    .ok_or_else(|| invalid("related node is no longer active"))?;
                if organizer_revision(&node) != *revision {
                    return Err(invalid("related node changed during link review"));
                }
                if let Some(path) = paths.get(id.as_str()) {
                    let (case, previous) = managed
                        .get(id)
                        .ok_or_else(|| invalid("missing managed node"))?;
                    if !verified(previous, &states[*path], case)? {
                        return Err(invalid("managed node changed during link review"));
                    }
                }
            }
            let mut reserved = vault.linked_pairs(expected)?;
            let mut updates = BTreeMap::<String, UpsertNodeInput>::new();
            for link in retired.iter().chain(links) {
                if link.from == link.target
                    || !expected.contains_key(&link.from)
                    || !expected.contains_key(&link.target)
                    || !paths.contains_key(link.from.as_str())
                    || !matches!(
                        link.relation.as_str(),
                        "links" | "causes" | "depends_on" | "supports"
                    )
                {
                    return Err(invalid("unauthorized link or relation"));
                }
            }
            for edge in retired {
                if paths.get(edge.from.as_str()) == paths.get(edge.target.as_str()) {
                    return Err(invalid("review cannot remove a within-note edge"));
                }
                let input = updates
                    .entry(edge.from.clone())
                    .or_insert_with(|| managed[&edge.from].1.to_upsert_node_input());
                let group = positive_group(input, &edge.relation)?;
                let target = format!("#{}", edge.target);
                let Some(index) = group.iter().position(|id| id == &target) else {
                    return Err(invalid("prior link changed during review"));
                };
                group.remove(index);
                reserved.remove(&pair(&edge.from, &edge.target));
            }
            for (claim, keep) in decisions {
                let (effect, cause) = (&claim.effect, &claim.cause);
                if !expected.contains_key(effect)
                    || !expected.contains_key(cause)
                    || !paths.contains_key(effect.as_str())
                    || !paths.contains_key(cause.as_str())
                {
                    return Err(invalid("missing current causal evidence"));
                }
                let old = &managed[effect].1;
                let records = cases
                    .records
                    .inactive
                    .entry(effect.clone())
                    .or_insert_with(|| old.inactive_causes.clone());
                if manual && *keep {
                    cases.confirmed.insert((effect.clone(), cause.clone()));
                }
                if claim.is_projected() {
                    if !manual
                        || vault.projected_revision(effect, cause)?.as_ref()
                            != Some(&claim.revision)
                    {
                        return Err(invalid("causal decision expired"));
                    }
                    let input = updates
                        .entry(effect.clone())
                        .or_insert_with(|| old.to_upsert_node_input());
                    if !*keep {
                        input
                            .causes
                            .retain(|id| id.trim_start_matches('#') != cause);
                        records.push(crate::ast::InactiveCause {
                            cause: cause.clone(),
                            revision: digest(claim.revision.as_bytes()),
                            status: CauseStatus::Withdrawn,
                        });
                        if states[paths[effect.as_str()]].omitted.contains(effect) {
                            input.sources.clear();
                        }
                    }
                    continue;
                }
                let pos = records
                    .iter()
                    .position(|r| {
                        r.cause == *cause
                            && r.revision == claim.revision
                            && r.status == CauseStatus::Pending
                    })
                    .ok_or_else(|| invalid("causal decision expired"))?;
                let input = updates
                    .entry(effect.clone())
                    .or_insert_with(|| old.to_upsert_node_input());
                if *keep {
                    if !reserved.insert(pair(effect, cause)) {
                        return Err(invalid("relationship already exists"));
                    }
                    input.causes.push(cause.clone());
                    records.remove(pos);
                } else {
                    // No new citation is asserted by a withdrawal. Retain an
                    // omitted point's historical anchor even after its line
                    // was removed from the source.
                    if states[paths[effect.as_str()]].omitted.contains(effect) {
                        input.sources.clear();
                    }
                    records[pos].status = CauseStatus::Withdrawn;
                }
            }
            for link in links {
                if link.relation == "causes"
                    && managed[&link.from]
                        .1
                        .inactive_causes
                        .iter()
                        .any(|r| r.cause == link.target)
                {
                    continue;
                }
                if !reserved.insert(pair(&link.from, &link.target)) {
                    continue;
                }
                let input = updates
                    .entry(link.from.clone())
                    .or_insert_with(|| managed[&link.from].1.to_upsert_node_input());
                positive_group(input, &link.relation)?.push(link.target.clone());
            }
            let mut next = states.clone();
            for (claim, _) in decisions {
                let effect = &claim.effect;
                let state = next.get_mut(paths[effect.as_str()]).unwrap();
                state
                    .pending_undo
                    .entry(effect.clone())
                    .or_default()
                    .insert(state.fingerprints[effect].clone());
            }
            if !updates.is_empty() {
                let mut grouped = BTreeMap::<String, Vec<_>>::new();
                let mut touched = BTreeMap::new();
                for (id, input) in updates {
                    let case = &managed[&id].0;
                    touched.insert(id, case.clone());
                    grouped.entry(case.clone()).or_default().push(input);
                }
                if manual {
                    cases.review_sources(vault, states, decisions)?;
                }
                cases.write(vault, grouped, !retired.is_empty() || !decisions.is_empty())?;
                for (id, case) in touched {
                    let (_, node) = cases
                        .nodes
                        .get(&id)
                        .filter(|(actual, _)| actual == &case)
                        .ok_or_else(|| invalid("missing updated node"))?;
                    let path = paths[id.as_str()];
                    let hash = fingerprint(node, path, &case)?
                        .ok_or_else(|| invalid("missing updated fingerprint"))?;
                    next.get_mut(path).unwrap().fingerprints.insert(id, hash);
                }
            }
            vault.check_link_sources(states)?;
            Ok(next)
        })
    }
}
