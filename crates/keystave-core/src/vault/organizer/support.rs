//! Additional evidence is a citation on an existing directed claim. It
//! cannot create a relationship, change its direction or grant ownership.
use super::{evidence::ProofText, freshness::PassageIndex};
use super::{
    invalid, links, occurrences::Occurrences, Assertions, Cases, OrganizerCauseReview,
    OrganizerEvidence, OrganizerState, Result, SourceLines, UpsertNodeInput, Vault,
};
use rusqlite::params;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(super) struct Report {
    pub cause: String,
    pub effect: String,
    pub anchor: String,
    pub stamp: String,
}

impl Cases {
    pub(super) fn verified_owners(
        &self,
        history: &super::OrganizerHistory<'_>,
    ) -> Result<BTreeMap<&str, &str>> {
        // Authenticate each participating point once, even for high-degree effects.
        let mut verified = BTreeMap::new();
        for (id, (case, node)) in &self.nodes {
            let Some((owner, _)) = node.sources.first().and_then(|s| s.rsplit_once('#')) else {
                continue;
            };
            if let Some(peer) = (history.recorded)(owner) {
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
        (scope, history): (&OrganizerEvidence<'_>, &super::OrganizerHistory<'_>),
        states: &mut BTreeMap<String, OrganizerState>,
        updates: &mut BTreeMap<String, Vec<UpsertNodeInput>>,
        claims: Occurrences<'_>,
        (path, source, assertions, prior): (&str, &SourceLines, &Assertions, &mut Vec<Report>),
    ) -> Result<()> {
        // Occurrence matching already authenticated the common author and
        // both endpoints. Reuse that exact case snapshot for the write.
        if claims.citations.is_empty() {
            return Ok(());
        }
        let mut deferred = Vec::new();
        let mut peers = claims.peers;
        let mut staged: BTreeSet<_> = updates.values().flatten().map(|n| n.id.clone()).collect();
        let mut touched = BTreeSet::new();
        let mut witnessed = BTreeSet::new();
        for (n, (cause, effect)) in claims.citations {
            let (case, e) = &peers.nodes[effect];
            let c = &peers.nodes[cause].1;
            let Some((owner, _)) = e.sources.first().and_then(|s| s.rsplit_once('#')) else {
                continue;
            };
            let authorized = (scope.peer)(owner);
            let Some(recorded) = authorized
                .or_else(|| (history.recorded)(owner))
                .filter(|p| p.path() == owner && owner != path)
            else {
                continue;
            };
            let event = source.events.scope(n.line_start, n.line_end);
            if !e.can_attest(cause)
                || !recorded
                    .events
                    .get(effect)
                    .is_some_and(|s| s.same_incident(event))
                || !assertions.supports(&c.content, &e.content, n.line_start, n.line_end)
                || !witnessed.insert((effect, cause))
            {
                continue;
            }
            let span = source.proof_span(n.line_start, n.line_end);
            let citation = n.citation(path);
            let previous = e.cause_sources.get(cause).and_then(|s| s.get(&citation));
            let Some(stamp) = source.proof_digest(
                span,
                assertions,
                (&c.content, &e.content),
                false,
                ProofText::Visible(previous.map(String::as_str)),
                None,
            ) else {
                continue;
            };
            let (effect, cause) = (&e.id, &c.id);
            if previous == Some(&stamp) {
                continue;
            }
            let Some(peer) = authorized else {
                // Keep the report with its own authenticated checkpoint.
                // The claim's Markdown and its author's state stay untouched.
                deferred.push(Report {
                    cause: cause.clone(),
                    effect: effect.clone(),
                    anchor: super::freshness::citation(n.line_start, n.line_end),
                    stamp,
                });
                continue;
            };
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
        // As with persisted citations, omission in a subsequent proposal
        // cannot erase an account. The live source still has to verify.
        prior.retain(|r| !witnessed.contains(&(r.effect.as_str(), r.cause.as_str())));
        prior.extend(deferred);
        if touched.is_empty() {
            return Ok(());
        }
        peers.nodes.retain(|id, _| touched.contains(id));
        self.include(peers)?;
        vault.check_link_sources(states)?;
        Ok(())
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

    pub(super) fn supporting_sources(
        &self,
        effect: &str,
        cause: &str,
    ) -> Result<Vec<(String, String, bool)>> {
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
        moved: &mut BTreeSet<String>,
    ) -> Result<()> {
        let db = self.db.connection();
        let mut stmt = db.prepare_cached(
            "SELECT s.cause,s.effect,s.anchor,
                    coalesce(s.binding,CASE WHEN p.identity IS NULL OR substr(s.stamp,17,1)>='f' THEN s.stamp ELSE '' END),
                    s.status,a.content,b.content,p.path,
                    CASE WHEN s.binding IS NULL AND substr(s.stamp,17,1)>='8' THEN
                      (SELECT bound_rhs FROM cause_proofs WHERE cause=s.cause AND effect=s.effect) END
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
            let migrated: Option<String> = row.get(8)?;
            let (status, current) =
                index.review(&anchor, &cause, &effect, &stamp, migrated.as_deref());
            if row.get::<_, i32>(4)? != status || current != anchor {
                affected.insert(row.get(7)?);
                if anchor != current {
                    moved.insert(row.get(1)?);
                }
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
