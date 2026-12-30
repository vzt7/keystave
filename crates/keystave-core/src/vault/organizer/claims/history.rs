//! Historical writers could publish several IDs for the same directed
//! incident. Reconcile the projection only. The documents, original stamps,
//! queue entries and mutation snapshots remain independently inspectable.
use super::*;
use crate::vault::OrganizerCauseReview;
use rusqlite::params;

// Low bits 1 and 2 belong to independent endpoint checks. A duplicate is
// hidden from Review, a conflicting decision is visible but cannot be kept.
const SHADOW: i32 = 4;
const CONFLICT: i32 = 8;

impl Vault {
    // Read event scopes only for repeated labels. Never infer an identity
    // from two equal labels or from a current citation alone. Even if one
    // note was removed, the other can identify both original signatures.
    fn historical_incidents(&self, mut records: Authored) -> Result<Incidents> {
        records.retain(|_, keys| !keys.is_empty());
        if records.len() < 2 {
            return Ok(Incidents::new());
        }
        let points = self.claim_points(records.keys())?;
        let mut groups = BTreeMap::<_, Vec<_>>::new();
        for (e, c) in records.keys() {
            if let Some((a, b)) = points.get(c).zip(points.get(e)) {
                groups
                    .entry(pair(&a.label, &b.label))
                    .or_default()
                    .push((a, b));
            }
        }
        let empty = Authored::new();
        let mut notes = Reports::new(self, &empty);
        let mut incidents = notes.match_incidents(records, &points, false, |notes, labels| {
            groups
                .get(labels)
                .filter(|g| g.len() > 1)
                .into_iter()
                .flatten()
                .flat_map(|(a, b)| [a, b])
                .filter_map(|p| p.sources.first())
                .map(|s| notes.scope(s))
                .filter(|s| s.numbered() && !s.ambiguous())
                .collect()
        });
        // A continuation connects two local chains through a shared
        // occurrence. Its local witness and its crossing deliberately
        // share a label pair and one ID. Preserve that structural role.
        let mut adjacent = self.db.connection().prepare_cached(
            "SELECT 1 FROM cause_proofs p
             JOIN cause_points a ON p.cause=a.id
             JOIN cause_points b ON p.effect=b.id AND a.path=b.path
             WHERE p.effect=?1 OR p.cause=?2",
        )?;
        let path = |id: &str| points.get(id)?.sources.first().map(|s| bounds(s).0);
        for group in incidents.values_mut().filter(|g| g.len() > 1) {
            let mut local_effects = BTreeSet::new();
            let mut local_causes = BTreeSet::new();
            for (e, c) in group.iter() {
                if path(e) == path(c) {
                    local_effects.insert(e.clone());
                    local_causes.insert(c.clone());
                }
            }
            for (e, c) in group.iter() {
                if path(e) != path(c)
                    && (local_effects.contains(e) || local_causes.contains(c))
                    && adjacent.exists(params![
                        local_effects.contains(e).then_some(c),
                        local_causes.contains(c).then_some(e)
                    ])?
                {
                    local_effects.remove(e);
                    local_causes.remove(c);
                }
            }
            group.retain(|(e, c)| {
                path(e) != path(c) || local_effects.contains(e) && local_causes.contains(c)
            });
        }
        Ok(incidents)
    }

    /// A saved decision takes precedence over a duplicate first nomination.
    /// With only nominations, keep the first eligible row in the supplied
    /// order. Keep the other source references for review and undo.
    pub fn organizer_review_aliases<'a>(
        &self,
        nominations: impl Iterator<Item = &'a OrganizerCauseReview>,
    ) -> Result<BTreeMap<Pair, Pair>> {
        let pending: Vec<_> = nominations.filter(|n| !n.suspended).collect();
        if pending.is_empty() {
            return Ok(BTreeMap::new());
        }
        let ids: Vec<_> = pending
            .iter()
            .map(|n| (n.effect.clone(), n.cause.clone()))
            .collect();
        let points = self.claim_points(ids.iter())?;
        let labels: BTreeSet<_> = ids
            .iter()
            .filter_map(|(e, c)| Some(pair(&points.get(e)?.label, &points.get(c)?.label)))
            .collect();
        let mut records = self.report_candidates(&labels.iter().collect::<Vec<_>>(), None)?;
        let mut priority = BTreeMap::new();
        let mut aliases = BTreeMap::new();
        for (i, (id, n)) in ids.into_iter().zip(pending).enumerate() {
            if records.contains_key(&id) {
                aliases.insert(id.clone(), id);
                continue;
            }
            priority.insert(id.clone(), i);
            records.insert(id, nomination(n));
        }
        for group in self
            .historical_incidents(records)?
            .into_values()
            .filter(|g| g.len() > 1)
        {
            let owner = group.iter().min_by_key(|k| priority.get(*k)).unwrap();
            for id in &group {
                if id != owner && priority.contains_key(id) {
                    aliases.insert(id.clone(), owner.clone());
                }
            }
        }
        Ok(aliases)
    }

    // Only repeated directed labels need a historical check. Include old
    // shadows even when another author was removed or changed by an undo.
    pub(in crate::vault::organizer) fn project_duplicate_causes(&self) -> Result<bool> {
        let db = self.db.connection();
        let mut query = db.prepare_cached(
            "WITH claims(effect,cause,lhs,rhs,blocked) AS (
                 SELECT effect,cause,coalesce(bound_lhs,lhs),coalesce(bound_rhs,rhs),blocked FROM cause_proofs
                 UNION ALL SELECT effect,cause,lhs,rhs,NULL FROM cause_reservations
             ), candidates AS (
                 SELECT p.*,count(*) OVER (PARTITION BY e.label,c.label) AS copies
                 FROM claims p JOIN cause_points e ON e.id=p.effect JOIN cause_points c ON c.id=p.cause
             ) SELECT effect,cause,lhs,rhs,blocked FROM candidates WHERE copies>1 OR blocked & 12 != 0")?;
        let mut rows = query.query([])?;
        let mut records = Authored::new();
        let mut active = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let id = (row.get(0)?, row.get(1)?);
            let stamps = [row.get::<_, Option<String>>(2)?, row.get(3)?];
            records.insert(id.clone(), signed_origins(stamps));
            if let Some(old) = row.get::<_, Option<i32>>(4)? {
                active.insert(id, (old, old & !(SHADOW | CONFLICT)));
            }
        }
        drop(rows);
        if active.is_empty() {
            return Ok(false);
        }
        for group in self
            .historical_incidents(records)?
            .into_values()
            .filter(|g| g.len() > 1)
        {
            let conflict = group.iter().any(|k| !active.contains_key(k));
            let owner = group
                .iter()
                .filter(|k| active.contains_key(*k))
                .min_by_key(|k| {
                    let bits = active[*k].1;
                    (bits & super::super::freshness::DISPUTES == 0, bits)
                });
            for id in &group {
                if let Some((_, bits)) = active.get_mut(id) {
                    if Some(id) != owner {
                        *bits |= SHADOW;
                    } else if conflict {
                        *bits |= CONFLICT;
                    }
                }
            }
        }
        let mut changed = false;
        for ((effect, cause), (old, next)) in active {
            if old != next {
                changed |= self.set_cause_status(&cause, &effect, old, next)?;
            }
        }
        Ok(changed)
    }

    pub(in crate::vault::organizer) fn set_cause_status(
        &self,
        cause: &str,
        effect: &str,
        old: i32,
        next: i32,
    ) -> Result<bool> {
        let db = self.db.connection();
        db.prepare_cached("UPDATE cause_proofs SET blocked=?3 WHERE cause=?1 AND effect=?2")?
            .execute(params![cause, effect, next])?;
        if next == 0 {
            db.prepare_cached("INSERT OR IGNORE INTO edges (source_id,target_id,branch_id,case_id,polarity,relation)
                SELECT cause,effect,'main',case_id,'positive','CAUSES' FROM cause_proofs WHERE cause=?1 AND effect=?2")?
                .execute(params![cause,effect])?;
        } else if old == 0 {
            db.prepare_cached("DELETE FROM edges WHERE source_id=?1 AND target_id=?2 AND branch_id='main' AND relation='CAUSES'")?
                .execute(params![cause,effect])?;
        }
        Ok(old == 0 || next == 0)
    }
}
