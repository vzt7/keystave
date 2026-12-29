//! Derive reviewable pairs from the graph and verified Markdown. Neither a
//! projected hold nor a hand-written marker grants ownership of a point.
use super::super::OrganizerCauseReview;
use super::{fingerprint, Cases, OrganizerState, Result, Vault};
use crate::ast::CauseStatus;
use std::collections::{BTreeMap, BTreeSet};

const PROJECTION: &str = "projection:";

impl OrganizerState {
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
        let mut query = self.db.connection().prepare_cached(
            "SELECT p.effect,p.cause,p.lhs,p.rhs,p.blocked,i.path
             FROM cause_proofs p CROSS JOIN cause_points i
             ON i.id=CASE WHEN p.blocked & 1 != 0 THEN p.cause ELSE p.effect END
             WHERE p.blocked != 0",
        )?;
        let mut rows = query.query([])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            out.push((row.get(5)?, projection(row)?));
        }
        Ok(out)
    }

    pub(super) fn projected_revision(&self, effect: &str, cause: &str) -> Result<Option<String>> {
        let mut query = self.db.connection().prepare_cached(
            "SELECT effect,cause,lhs,rhs,blocked FROM cause_proofs
             WHERE effect=?1 AND cause=?2 AND blocked != 0",
        )?;
        let mut rows = query.query([effect, cause])?;
        Ok(rows
            .next()?
            .map(projection)
            .transpose()?
            .map(|claim| claim.revision))
    }

    /// Called only after a successful case undo. Limit parsing to authors
    /// that have an outstanding review or a previously resolved version.
    pub fn organizer_reviews_after_undo<'a>(
        &self,
        states: impl Iterator<Item = &'a mut OrganizerState>,
        mut effects: BTreeSet<String>,
    ) -> Result<Vec<(String, OrganizerCauseReview)>> {
        let mut by_source = BTreeMap::new();
        for state in states {
            effects.extend(state.pending_undo.keys().cloned());
            if !state.path.is_empty() {
                by_source.insert(state.path.clone(), state);
            }
        }
        let cases = Cases::load(self, effects.iter().map(String::as_str))?;
        let mut restored = Vec::new();
        for (effect, (case, node)) in cases.nodes {
            let Some((path, _)) = node.sources.first().and_then(|s| s.rsplit_once("#L")) else {
                continue;
            };
            let Some(state) = by_source.get_mut(path) else {
                continue;
            };
            let Some(current) = state.fingerprints.get_mut(&effect) else {
                continue;
            };
            let Some(hash) = fingerprint(&node, path, &case)? else {
                continue;
            };
            if *current != hash {
                if !state
                    .pending_undo
                    .get_mut(&effect)
                    .is_some_and(|hashes| hashes.remove(&hash))
                {
                    continue;
                }
                *current = hash;
            }
            for item in node
                .inactive_causes
                .into_iter()
                .filter(|c| c.status == CauseStatus::Pending)
            {
                let mut claim = OrganizerCauseReview::pending(&effect, &item.cause, 0);
                claim.revision = item.revision;
                restored.push((path.to_owned(), claim));
            }
        }
        Ok(restored)
    }
}
