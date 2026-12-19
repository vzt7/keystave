use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::ast::normalize_node_id;
use crate::error::Result;

use super::GraphDb;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WhatIfStepReference {
    pub relation: String,
    /// Referenced ID as written on the step, regardless of graph direction.
    pub target_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WhatIfStepPreview {
    pub node_id: String,
    pub promoted_id: String,
    pub kind: String,
    pub content: String,
    pub references: Vec<WhatIfStepReference>,
}

impl GraphDb {
    /// Plan an append in document order. Even unresolved references must stay
    /// reserved so a new ID cannot quietly turn them into internal links.
    pub(crate) fn promotion_id_map<'a>(
        &self,
        ids: impl Iterator<Item = &'a str>,
        references: impl Iterator<Item = &'a str>,
    ) -> Result<BTreeMap<String, String>> {
        let ids: Vec<_> = ids.collect();
        let mut reserved: BTreeSet<_> = ids
            .iter()
            .copied()
            .chain(references)
            .map(normalize_node_id)
            .collect();
        let mut on_main = self.conn.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
        )?;
        let mut exists = |id: &str| on_main.query_row([id], |row| row.get::<_, bool>(0));
        let mut remapped = BTreeMap::new();
        let mut seq = 1;
        for id in ids {
            if !exists(id)? {
                continue;
            }
            loop {
                let fresh = format!("w-promoted-{seq:02}");
                seq += 1;
                if !exists(&fresh)? && reserved.insert(fresh.clone()) {
                    remapped.insert(id.to_owned(), fresh);
                    break;
                }
            }
        }
        Ok(remapped)
    }

    /// Read all authored steps from the same snapshot as the canvas. Folded
    /// steps and references to absent nodes are still written on promotion.
    pub(crate) fn what_if_step_previews(&self) -> Result<BTreeMap<String, Vec<WhatIfStepPreview>>> {
        let mut previews = BTreeMap::new();
        let branches = self.what_if_branch_ids()?;
        if branches.is_empty() {
            return Ok(previews);
        }
        let mut nodes = self.conn.prepare_cached(
            "SELECT id, kind, content FROM nodes WHERE branch_id = ?1 AND is_branch_step = 1 ORDER BY line_number, id",
        )?;
        let mut refs = self.conn.prepare_cached(
            "SELECT relation, source_id AS target FROM edges
             WHERE branch_id = ?1 AND target_id = ?2 AND relation IN ('CAUSES', 'SUPPORTS')
             UNION ALL
             SELECT relation, target_id AS target FROM edges
             WHERE branch_id = ?1 AND source_id = ?2 AND relation NOT IN ('CAUSES', 'SUPPORTS')
             ORDER BY relation, target",
        )?;
        for branch in branches {
            let mut steps = Vec::new();
            let mut rows = nodes.query([&branch])?;
            while let Some(row) = rows.next()? {
                let id: String = row.get(0)?;
                let references = refs
                    .query_map([&branch, &id], |r| {
                        Ok(WhatIfStepReference {
                            relation: r.get(0)?,
                            target_id: r.get(1)?,
                        })
                    })?
                    .collect::<rusqlite::Result<_>>()?;
                steps.push(WhatIfStepPreview {
                    node_id: id.clone(),
                    promoted_id: id,
                    kind: row.get(1)?,
                    content: row.get(2)?,
                    references,
                });
            }
            let mut remapped = self.promotion_id_map(
                steps.iter().map(|step| step.node_id.as_str()),
                steps
                    .iter()
                    .flat_map(|step| &step.references)
                    .map(|r| r.target_id.as_str()),
            )?;
            for step in &mut steps {
                if let Some(id) = remapped.remove(&step.node_id) {
                    step.promoted_id = id;
                }
            }
            previews.insert(branch, steps);
        }
        Ok(previews)
    }
}
