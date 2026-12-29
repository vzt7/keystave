//! Additional evidence is a citation on an existing directed claim. It
//! cannot create a relationship, change its direction or grant ownership.
use super::freshness::PassageIndex;
use super::{
    invalid, links, Assertions, Cases, OrganizerCauseReview, OrganizerContextNode,
    OrganizerEvidence, OrganizerProposal, OrganizerState, Result, SourceLines, UpsertNodeInput,
    Vault,
};
use rusqlite::params;
use std::collections::{BTreeMap, BTreeSet};

type ProposalContext<'a> = (
    &'a OrganizerProposal,
    &'a BTreeMap<&'a str, String>,
    &'a BTreeMap<&'a str, &'a OrganizerContextNode>,
    &'a super::occurrences::Occurrences<'a>,
);

impl Cases {
    pub(super) fn verified_owners(
        &self,
        scope: &OrganizerEvidence<'_>,
    ) -> Result<BTreeMap<&str, &str>> {
        // Authenticate each participating point once, even for high-degree effects.
        let mut verified = BTreeMap::new();
        for (id, (case, node)) in &self.nodes {
            let Some((owner, _)) = node.sources.first().and_then(|s| s.rsplit_once('#')) else {
                continue;
            };
            if let Some(peer) = (scope.peer)(owner) {
                if peer.path() == owner && links::verified(node, peer, case)? {
                    verified.insert(id.as_str(), owner);
                }
            }
        }
        Ok(verified)
    }

    /// Only an authenticated peer can receive a supplemental citation.
    /// Require an explicit repetition in the same identified incident.
    pub(super) fn corroborate(
        &mut self,
        vault: &Vault,
        scope: &OrganizerEvidence<'_>,
        states: &mut BTreeMap<String, OrganizerState>,
        updates: &mut BTreeMap<String, Vec<UpsertNodeInput>>,
        (proposal, aliases, context, claims): ProposalContext<'_>,
        (path, source, assertions): (&str, &SourceLines, &Assertions),
    ) -> Result<BTreeSet<String>> {
        let mut refs = BTreeMap::new();
        for n in &proposal.nodes {
            for edge in n.edges.iter().filter(|e| e.relation == "causes") {
                let pair = (edge.target.as_str(), n.key.as_str());
                // An extended report can have its own local copy of a
                // boundary point. Its citation still belongs to the author.
                let Some((cause, effect)) =
                    claims.reported.get(&pair).copied().or_else(|| {
                        Some((aliases.get(pair.0)?.as_str(), aliases[pair.1].as_str()))
                    })
                else {
                    continue;
                };
                let Some(e) = context.get(effect).filter(|e| !e.owned) else {
                    continue;
                };
                let Some((owner, _)) = e.sources.first().and_then(|s| s.rsplit_once('#')) else {
                    continue;
                };
                let Some(peer) = (scope.peer)(owner).filter(|p| p.path() == owner && owner != path)
                else {
                    continue;
                };
                let event = source.events.scope(n.line_start, n.line_end);
                if !peer
                    .events
                    .get(effect)
                    .is_some_and(|s| s.same_incident(event))
                {
                    continue;
                }
                let Some(c) = context.get(cause).filter(|c| !c.owned) else {
                    continue;
                };
                if !peer.fingerprints.contains_key(cause)
                    || !assertions.supports(&c.content, &e.content, n.line_start, n.line_end)
                {
                    continue;
                }
                let span = source.proof_span(n.line_start, n.line_end);
                if let Some(stamp) =
                    PassageIndex::sign(source, assertions, span, &c.content, &e.content, false)
                {
                    refs.insert((&e.id, &c.id), (owner, n.citation(path), stamp));
                }
            }
        }
        if refs.is_empty() {
            return Ok(BTreeSet::new());
        }
        let mut peers = Cases::load(
            vault,
            refs.keys().flat_map(|(a, b)| [a.as_str(), b.as_str()]),
        )?;
        let verified = peers.verified_owners(scope)?;
        let mut supported = BTreeSet::new();
        let mut staged: BTreeSet<_> = updates.values().flatten().map(|n| n.id.clone()).collect();
        let mut touched = BTreeSet::new();
        for ((effect, cause), (owner, citation, stamp)) in refs {
            let Some(peer) = (scope.peer)(owner) else {
                continue;
            };
            if verified.get(effect.as_str()) != Some(&owner)
                || verified.get(cause.as_str()) != Some(&owner)
            {
                continue;
            }
            let (case, e) = &peers.nodes[effect];
            if !e.cause_proofs.contains_key(cause) {
                continue;
            }
            supported.extend([effect.clone(), cause.clone()]);
            if e.cause_sources.get(cause).and_then(|s| s.get(&citation)) == Some(&stamp) {
                continue;
            }
            states
                .entry(owner.to_string())
                .or_insert_with(|| peer.clone());
            let changed = updates.entry(case.clone()).or_default();
            touched.insert(effect.clone());
            if staged.insert(effect.clone()) {
                changed.push(e.to_upsert_node_input());
            }
            self.records
                .citations
                .entry(effect.clone())
                .or_default()
                .push((cause.clone(), citation, stamp));
        }
        peers.nodes.retain(|id, _| touched.contains(id));
        self.include(peers)?;
        vault.check_link_sources(states)?;
        Ok(supported)
    }

    /// Keeping a disputed hop acknowledges only the current conflict. Keep
    /// monitoring this account, without treating a denial as positive proof.
    pub(super) fn review_sources(
        &mut self,
        vault: &Vault,
        states: &BTreeMap<String, OrganizerState>,
        decisions: &[(OrganizerCauseReview, bool)],
    ) -> Result<()> {
        let mut conflicts = BTreeMap::<String, Vec<_>>::new();
        for (claim, keep) in decisions {
            let (effect, cause) = (&claim.effect, &claim.cause);
            for (path, anchor, conflict) in vault.supporting_sources(effect, cause)? {
                if !states.contains_key(&path) {
                    return Err(invalid("unverified additional source"));
                }
                if *keep && conflict {
                    conflicts
                        .entry(path)
                        .or_default()
                        .push((effect, cause, anchor));
                }
            }
        }
        for (path, claims) in conflicts {
            let raw = std::fs::read_to_string(vault.mutation_path(&path)?)?;
            let mut index = PassageIndex::new(&raw, &path);
            for (effect, cause, anchor) in claims {
                let stamp = index
                    .issue(
                        Some(&anchor),
                        None,
                        &self.nodes[cause].1.content,
                        &self.nodes[effect].1.content,
                        true,
                    )
                    .ok_or_else(|| invalid("missing disputed passage"))?;
                self.records
                    .citations
                    .entry(effect.clone())
                    .or_default()
                    .push((cause.clone(), format!("{path}#{anchor}"), stamp));
            }
        }
        Ok(())
    }
}

impl Vault {
    /// Review only the additional citations for this directed pair.
    pub fn organizer_supporting_sources(&self, effect: &str, cause: &str) -> Result<Vec<String>> {
        let mut available = Vec::new();
        for (path, anchor, _) in self.supporting_sources(effect, cause)? {
            if self.mutation_path(&path)?.try_exists()? {
                available.push(format!("{path}#{anchor}"));
            }
        }
        Ok(available)
    }

    fn supporting_sources(&self, effect: &str, cause: &str) -> Result<Vec<(String, String, bool)>> {
        let mut q = self.db.connection().prepare_cached(
            "SELECT path,anchor,status FROM cause_sources
             WHERE cause=?1 AND effect=?2 AND status != 0 ORDER BY path",
        )?;
        let mut rows = q.query([cause, effect])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            out.push((row.get(0)?, row.get(1)?, row.get::<_, i32>(2)? < 0));
        }
        Ok(out)
    }

    /// Recheck a reporting source once. Only its primary accounts need
    /// reconsideration when this independent contribution changes.
    pub(super) fn refresh_support(
        &self,
        path: &str,
        affected: &mut BTreeSet<String>,
    ) -> Result<()> {
        let db = self.db.connection();
        let mut stmt = db.prepare_cached(
            "SELECT s.cause,s.effect,s.anchor,s.stamp,s.status,a.content,b.content,p.path
             FROM cause_sources s CROSS JOIN cause_points p ON p.id=s.effect
             CROSS JOIN nodes a ON a.id=s.cause AND a.branch_id='main'
             CROSS JOIN nodes b ON b.id=s.effect AND b.branch_id='main' WHERE s.path=?1",
        )?;
        let mut rows = stmt.query([path])?;
        let Some(first) = rows.next()? else {
            return Ok(());
        };
        let text = self
            .mutation_path(path)
            .ok()
            .and_then(|file| std::fs::read_to_string(file).ok())
            .unwrap_or_default();
        let index = PassageIndex::new(&text, path);
        let mut changed = Vec::new();
        let mut row = first;
        loop {
            let (anchor, stamp, cause, effect): (String, String, String, String) =
                (row.get(2)?, row.get(3)?, row.get(5)?, row.get(6)?);
            let (status, current) = index.review(&anchor, &cause, &effect, &stamp);
            if row.get::<_, i32>(4)? != status || current != anchor {
                affected.insert(row.get(7)?);
                changed.push((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    status,
                    current,
                ));
            }
            let Some(next) = rows.next()? else { break };
            row = next;
        }
        drop(rows);
        for (c, e, verdict, current) in changed {
            db.prepare_cached(
                "UPDATE cause_sources SET status=?4,anchor=?5 WHERE path=?1 AND cause=?2 AND effect=?3",
            )?
            .execute(params![path, c, e, verdict,current])?;
        }
        Ok(())
    }
}
