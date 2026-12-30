//! Derive reviewable pairs from the graph and verified Markdown. Neither a
//! projected hold nor a hand-written marker grants ownership of a point.
use super::super::OrganizerCauseReview;
use super::{fingerprint, Cases, OrganizerState, Result, Vault};
use crate::ast::{CauseStatus, EdgeRelation};
use std::collections::{BTreeMap, BTreeSet};

const PROJECTION: &str = "projection:";

type ChangedReviews = BTreeMap<String, Vec<(String, OrganizerCauseReview)>>;

impl OrganizerState {
    /// A source correction can suspend an existing author in a peer note.
    /// Retain only the authenticated pre-suspension version of that author.
    pub fn remember_suspended(&mut self, previous: &Self, effects: &BTreeSet<&str>) {
        if effects.is_empty() || self.path != previous.path {
            return;
        }
        for (id, hash) in &previous.fingerprints {
            if effects.contains(id.as_str()) && self.fingerprints.get(id) != Some(hash) {
                self.pending_undo
                    .entry(id.clone())
                    .or_default()
                    .insert(hash.clone());
            }
        }
    }

    /// Membership is a prerequisite for displaying an action. The writer
    /// independently verifies the actual fingerprint against disk.
    pub fn tracks_point(&self, id: &str) -> bool {
        self.fingerprints.contains_key(id)
    }
}

impl OrganizerCauseReview {
    /// A held edge still exists in Markdown. Keep its token disjoint from
    /// that of a pending marker even if the source bytes have not changed.
    pub fn is_projected(&self) -> bool {
        self.revision.starts_with(PROJECTION)
    }
}

fn projection(row: &rusqlite::Row<'_>) -> Result<OrganizerCauseReview> {
    let effect: String = row.get(0)?;
    let cause: String = row.get(1)?;
    let mut claim = OrganizerCauseReview::pending(&effect, &cause, 0);
    let input = (
        &effect,
        &cause,
        row.get::<_, String>(2)?,
        row.get::<_, String>(3)?,
        row.get::<_, i64>(4)?,
    );
    let hash = blake3::hash(&serde_json::to_vec(&input)?);
    claim.revision = format!("{PROJECTION}{hash}");
    Ok(claim)
}

impl Vault {
    /// Only held pairs are read, regardless of project size. The host
    /// supplies the separate endpoint, ownership and source version checks.
    pub fn organizer_projected_reviews(&self) -> Result<Vec<(String, OrganizerCauseReview)>> {
        self.organizer_projected_review_page(0, i64::MAX as usize)
    }

    pub fn organizer_projected_review_count(&self) -> Result<usize> {
        Ok(self
            .db
            .connection()
            .prepare_cached(
                "SELECT count(*) FROM cause_proofs WHERE blocked != 0 AND blocked & 4 = 0",
            )?
            .query_row([], |row| row.get(0))?)
    }

    /// Check a batch of directed claims without reading the entire review
    /// list or fetching either endpoint. Only the supplied keys are probed.
    pub fn organizer_projected_subset<'a>(
        &self,
        pairs: impl Iterator<Item = (&'a str, &'a str)>,
    ) -> Result<BTreeSet<(String, String)>> {
        let pairs: Vec<_> = pairs.collect();
        if pairs.is_empty() {
            return Ok(BTreeSet::new());
        }
        let mut query = self.db.connection().prepare_cached(
            "SELECT p.effect,p.cause FROM json_each(?1) j CROSS JOIN cause_proofs p
             ON p.effect=json_extract(j.value,'$[0]') AND p.cause=json_extract(j.value,'$[1]')
             WHERE p.blocked != 0 AND p.blocked & 4 = 0",
        )?;
        let rows = query.query_map([serde_json::to_string(&pairs)?], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Only candidate planning needs the full set. Do not hydrate endpoints
    /// or calculate revision tokens while reserving these pairs.
    pub fn organizer_projected_keys(&self) -> Result<Vec<(String, String)>> {
        let mut stmt = self
            .db
            .connection()
            .prepare_cached("SELECT effect,cause FROM cause_proofs WHERE blocked != 0")?;
        let keys = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(keys.collect::<rusqlite::Result<_>>()?)
    }

    pub fn organizer_projected_review_page(
        &self,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<(String, OrganizerCauseReview)>> {
        let mut query = self.db.connection().prepare_cached(
            "SELECT p.effect,p.cause,p.lhs,p.rhs,p.blocked,coalesce(i.path,'')
             FROM cause_proofs p LEFT JOIN cause_points i
             ON i.id=CASE WHEN p.blocked & 1 != 0 THEN p.cause ELSE p.effect END
             WHERE p.blocked != 0 AND p.blocked & 4 = 0 ORDER BY p.effect,p.cause LIMIT ?1 OFFSET ?2",
        )?;
        let mut rows = query.query([limit, offset])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            out.push((row.get(5)?, projection(row)?));
        }
        Ok(out)
    }

    /// Re-read a single decision independently of offsets in the live list.
    pub fn organizer_projected_review(
        &self,
        effect: &str,
        cause: &str,
    ) -> Result<Option<OrganizerCauseReview>> {
        let mut query = self.db.connection().prepare_cached(
            "SELECT effect,cause,lhs,rhs,blocked FROM cause_proofs
             WHERE effect=?1 AND cause=?2 AND blocked != 0 AND blocked & 4 = 0",
        )?;
        let mut rows = query.query([effect, cause])?;
        rows.next()?.map(projection).transpose()
    }

    pub(super) fn projected_revision(&self, effect: &str, cause: &str) -> Result<Option<String>> {
        Ok(self
            .organizer_projected_review(effect, cause)?
            .map(|c| c.revision))
    }

    /// Observe only the authors of open or reversible reviews. The graph can
    /// advance many times without touching one of these documents. Never
    /// parse an unchanged case or treat its index hash as write authority.
    pub fn changed_organizer_reviews<'a>(
        &self,
        states: impl Iterator<Item = &'a mut OrganizerState>,
        mut effects: BTreeSet<String>,
        observed: &mut BTreeMap<String, String>,
        undone: &mut BTreeMap<String, String>,
    ) -> Result<ChangedReviews> {
        let mut by_source = BTreeMap::new();
        let pending = !effects.is_empty();
        for state in states {
            if !state.path.is_empty() && (pending || !state.pending_undo.is_empty()) {
                effects.extend(state.pending_undo.keys().cloned());
                by_source.insert(
                    state.path.as_str(),
                    (
                        &mut state.fingerprints,
                        &mut state.pending_undo,
                        &mut state.undo_nominations,
                    ),
                );
            }
        }
        if effects.is_empty() {
            observed.clear();
            return Ok(BTreeMap::new());
        }
        let mut query = self.db.connection().prepare_cached(
            "SELECT p.id,p.path,c.content_hash FROM cause_points p
             JOIN cases c ON c.case_id=p.case_id WHERE p.id IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = query.query([serde_json::to_string(&effects)?])?;
        let mut versions = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let path: String = row.get(1)?;
            let case: String = row.get(2)?;
            let Some(hash) = by_source
                .get(path.as_str())
                .and_then(|(known, ..)| known.get(&id))
            else {
                continue;
            };
            // Undo may restore exactly the previously observed document before
            // the host has seen the intermediate decision. Bind both sides.
            let stamp = format!("{case}:{hash}");
            if observed.get(&id) == Some(&stamp) {
                effects.remove(&id);
            }
            versions.insert(id, stamp);
        }
        *observed = versions;
        let cases = Cases::load(self, effects.iter().map(String::as_str))?;
        let mut restored: ChangedReviews = effects.into_iter().map(|id| (id, Vec::new())).collect();
        for (effect, (case, node)) in cases.nodes {
            let Some((path, _)) = node.sources.first().and_then(|s| s.rsplit_once("#L")) else {
                continue;
            };
            let Some((fingerprints, undo, nominations)) = by_source.get_mut(path) else {
                continue;
            };
            let Some(current) = fingerprints.get_mut(&effect) else {
                continue;
            };
            let Some(hash) = fingerprint(&node, path, &case)? else {
                continue;
            };
            let reviews = restored.get_mut(&effect).unwrap();
            if *current != hash {
                let Some(known) = undo.get_mut(&effect) else {
                    continue;
                };
                if !known.remove(&hash) {
                    continue;
                }
                if known.is_empty() {
                    undo.remove(&effect);
                }
                // Several decisions on this effect can be undone between
                // observations. The restored author tells us which remain.
                if let Some(claims) = nominations.get_mut(&effect) {
                    let reopened = claims.extract_if(.., |claim| {
                        !node.has_edge(EdgeRelation::Causes, &claim.cause)
                            && !node.inactive_causes.iter().any(|r| r.cause == claim.cause)
                    });
                    reviews.extend(reopened.map(|claim| (path.to_owned(), claim)));
                    if claims.is_empty() {
                        nominations.remove(&effect);
                    }
                }
                *current = hash;
                undone.insert(effect.clone(), path.to_owned());
            }
            for item in node
                .inactive_causes
                .into_iter()
                .filter(|c| c.status == CauseStatus::Pending)
            {
                let mut claim = OrganizerCauseReview::pending(&effect, &item.cause, 0);
                claim.revision = item.revision;
                reviews.push((path.to_owned(), claim));
            }
        }
        Ok(restored)
    }
}
