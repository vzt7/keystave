use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::error::{KeystaveError, Result};
use crate::mode::{normalize_kind_key, NodeMaturity};

/// Visible text for comparing observation labels. It is never an identity
/// by itself. Keep the original Markdown in the node and its fingerprint.
pub(crate) fn summary_text(text: &str) -> String {
    let mut visible = String::new();
    if text.contains(['*', '_', '`', '[', '<']) {
        use pulldown_cmark::{Event, Parser};
        for e in Parser::new(text) {
            if let Event::Text(t) | Event::Code(t) = e {
                visible.push_str(&t)
            }
        }
    }
    let label = if visible.is_empty() { text } else { &visible };
    compact_spacing(label.trim().trim_end_matches(['。', '.']))
}

pub(crate) fn compact_spacing(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    for part in text.split_whitespace() {
        // "1 号" and "1号" are interchangeable, "1 2" and "12" are not.
        if !result.is_empty() && !result.ends_with(is_han) && !part.starts_with(is_han) {
            result.push(' ');
        }
        result.push_str(part);
    }
    result
}

pub(crate) fn is_han(c: char) -> bool {
    matches!(c, '\u{3400}'..='\u{9fff}')
}

/// Normalizes a node ID by trimming whitespace and stripping an optional leading `#`.
pub fn normalize_node_id(raw: &str) -> String {
    raw.trim().trim_start_matches('#').to_string()
}

/// Normalizes a node `kind` tag (delegates to [`crate::mode::normalize_kind_key`]).
pub fn normalize_kind(raw: &str) -> String {
    normalize_kind_key(raw)
}

pub fn is_valid_node_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '/'))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CaseFrontmatter {
    pub case_id: String,
    pub title: String,
    #[serde(default = "default_track")]
    pub track: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub summary: String,
    #[serde(flatten, default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, serde_yaml::Value>,
}

fn default_track() -> String {
    "main".to_string()
}

fn default_status() -> String {
    "active".to_string()
}

impl CaseFrontmatter {
    pub fn to_deterministic_yaml_block(&self) -> String {
        let tags_rendered = self
            .tags
            .iter()
            .map(|t| format!("\"{}\"", escape_yaml_str(t)))
            .collect::<Vec<_>>()
            .join(", ");
        let mut lines = vec![
            "---".to_string(),
            format!("case_id: \"{}\"", escape_yaml_str(&self.case_id)),
            format!("title: \"{}\"", escape_yaml_str(&self.title)),
            format!("track: \"{}\"", escape_yaml_str(&self.track)),
            format!("tags: [{tags_rendered}]"),
            format!("status: \"{}\"", escape_yaml_str(&self.status)),
            format!("summary: \"{}\"", escape_yaml_str(&self.summary)),
        ];
        for (k, v) in &self.extra {
            if k == "mode" {
                continue;
            }
            if let Ok(rendered) = serde_yaml::to_string(&BTreeMap::from([(k, v)])) {
                let clean = rendered.trim();
                if !clean.is_empty() && clean != "{}" {
                    lines.push(clean.to_string());
                }
            }
        }
        lines.push("---".to_string());
        lines.join("\n")
    }
}

fn escape_yaml_str(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PrinciplesFrontmatter {
    pub principles_set: String,
    #[serde(flatten, default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, serde_yaml::Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeStatus {
    Active,
    Falsified,
    Stale,
}

impl NodeStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            NodeStatus::Active => "active",
            NodeStatus::Falsified => "falsified",
            NodeStatus::Stale => "stale",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgePolarity {
    Positive,
    Negative,
}

impl EdgePolarity {
    pub fn as_str(&self) -> &'static str {
        match self {
            EdgePolarity::Positive => "positive",
            EdgePolarity::Negative => "negative",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum EdgeRelation {
    Causes,
    Supports,
    DependsOn,
    Links,
    Falsifies,
    Supersedes,
}

impl EdgeRelation {
    pub fn from_label(label: &str) -> Option<Self> {
        match label.trim().to_ascii_lowercase().as_str() {
            "causes" => Some(Self::Causes),
            "supports" => Some(Self::Supports),
            "depends_on" => Some(Self::DependsOn),
            "links" => Some(Self::Links),
            "falsifies" => Some(Self::Falsifies),
            "supersedes" => Some(Self::Supersedes),
            _ => None,
        }
    }

    pub fn as_sql_str(&self) -> &'static str {
        match self {
            EdgeRelation::Causes => "CAUSES",
            EdgeRelation::Supports => "SUPPORTS",
            EdgeRelation::DependsOn => "DEPENDS_ON",
            EdgeRelation::Links => "LINKS",
            EdgeRelation::Falsifies => "FALSIFIES",
            EdgeRelation::Supersedes => "SUPERSEDES",
        }
    }

    pub fn polarity(&self) -> EdgePolarity {
        match self {
            EdgeRelation::Causes
            | EdgeRelation::Supports
            | EdgeRelation::DependsOn
            | EdgeRelation::Links => EdgePolarity::Positive,
            EdgeRelation::Falsifies | EdgeRelation::Supersedes => EdgePolarity::Negative,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InlineEdgeGroup {
    pub relation: EdgeRelation,
    pub target_ids: Vec<String>,
}

impl InlineEdgeGroup {
    pub fn format_markdown_line(&self) -> String {
        let refs = self
            .target_ids
            .iter()
            .map(|id| format!("#{}", normalize_node_id(id)))
            .collect::<Vec<_>>()
            .join(", ");
        let prefix = match self.relation {
            EdgeRelation::Causes => "<- causes",
            EdgeRelation::Supports => "<- supports",
            EdgeRelation::DependsOn => "<- depends_on",
            EdgeRelation::Links => "-> links",
            EdgeRelation::Falsifies => "! falsifies",
            EdgeRelation::Supersedes => "! supersedes",
        };
        format!("  - {prefix}: {refs}")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedGraphEdge {
    pub source_id: String,
    pub target_id: String,
    pub polarity: EdgePolarity,
    pub relation: EdgeRelation,
}

/// Non-asserting metadata on a managed effect. Only an ordinary CAUSES
/// edge can participate in recall, rendering or invalidation cascades.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InactiveCause {
    pub cause: String,
    pub status: CauseStatus,
    pub revision: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CauseStatus {
    Pending,
    /// A local assertion omitted after a verified correction. Only this
    /// state permits fresh positive evidence to reopen a review.
    Retired,
    Withdrawn,
}

impl InactiveCause {
    fn parse(line: &str) -> Option<Self> {
        let mut fields = line.strip_prefix("- @cause-review: ")?.split_whitespace();
        let cause = fields.next()?.strip_prefix('#')?;
        let status = match fields.next()? {
            "pending" => CauseStatus::Pending,
            "retired" => CauseStatus::Retired,
            "withdrawn" => CauseStatus::Withdrawn,
            _ => return None,
        };
        let revision = fields.next()?;
        if !is_valid_node_id(cause)
            || blake3::Hash::from_hex(revision).is_err()
            || fields.next().is_some()
        {
            return None;
        }
        Some(Self {
            cause: cause.to_owned(),
            status,
            revision: revision.to_owned(),
        })
    }
}

/// Directed organizer evidence, in graph order (cause, effect). Other
/// Markdown and tool input have no implicit ownership or write authority.
pub(crate) type CauseProofs = BTreeMap<String, [String; 2]>;

/// One endpoint of a directed proof. The first stamp identifies the claim.
/// If it cites a different passage, a second stamp can bind the observation.
pub(crate) struct EndpointProof<'a> {
    pub claim: &'a str,
    pub observation: Option<&'a str>,
}

impl<'a> EndpointProof<'a> {
    pub fn parse(raw: &'a str) -> Option<Self> {
        let (claim, observation) = match raw.split_once('+') {
            Some((claim, observation)) => (claim, Some(observation)),
            None => (raw, None),
        };
        blake3::Hash::from_hex(claim).ok()?;
        if let Some(stamp) = observation {
            blake3::Hash::from_hex(stamp).ok()?;
        }
        Some(Self { claim, observation })
    }

    pub fn with_observation(claim: &str, observation: &str) -> String {
        format!("{claim}+{observation}")
    }
}

fn parse_cause_proof(line: &str) -> Option<(String, [String; 2])> {
    let mut parts = line.strip_prefix("- @cause-proof: ")?.split_whitespace();
    let id = parts.next()?.strip_prefix('#')?;
    let hashes = [parts.next()?, parts.next()?];
    (is_valid_node_id(id)
        && parts.next().is_none()
        && hashes.iter().all(|s| EndpointProof::parse(s).is_some()))
    .then(|| (id.to_owned(), hashes.map(str::to_owned)))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AstNode {
    pub id: String,
    #[serde(alias = "node_type")]
    pub kind: String,
    pub event_time: Option<String>,
    pub entities: Vec<String>,
    pub is_folded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maturity: Option<NodeMaturity>,
    pub recorded_at: Option<String>,
    pub invalidated_at: Option<String>,
    #[serde(default)]
    pub revalidated_at: Option<String>,
    pub status: NodeStatus,
    pub content: String,
    pub section_heading: Option<String>,
    pub line_number: usize,
    pub edge_groups: Vec<InlineEdgeGroup>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inactive_causes: Vec<InactiveCause>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub cause_proofs: BTreeMap<String, [String; 2]>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub cause_sources: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default)]
    pub sources: Vec<String>,
}

/// Extracts a normalized ISO date (`YYYY-MM-DD` or `YYYY-MM`) from a Markdown `##` section heading
/// when a node inside that section does not declare an inline `@date` token.
pub fn extract_date_from_section_heading(section_heading: &str) -> Option<String> {
    let trimmed = section_heading.trim().trim_start_matches('#').trim();
    if trimmed.len() < 6 {
        return None;
    }

    let chars: Vec<(usize, char)> = trimmed.char_indices().collect();
    for idx in 0..chars.len() {
        let (byte_pos, ch) = chars[idx];
        if !ch.is_ascii_digit() {
            continue;
        }
        if idx > 0 && chars[idx - 1].1.is_ascii_digit() {
            continue;
        }
        let tail = &trimmed[byte_pos..];
        if tail.len() < 6 {
            continue;
        }
        let year_slice = tail.get(0..4)?;
        if !year_slice.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let year: u16 = year_slice.parse().ok()?;
        if !(1900..=2199).contains(&year) {
            continue;
        }

        let after_year = &tail[4..];
        if let Some(after_nian) = after_year.strip_prefix('年') {
            let month_digits: String = after_nian
                .chars()
                .take(2)
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if month_digits.is_empty() {
                continue;
            }
            let month: u8 = match month_digits.parse() {
                Ok(m) if (1..=12).contains(&m) => m,
                _ => continue,
            };
            let after_month = &after_nian[month_digits.len()..];
            if let Some(after_yue) = after_month.strip_prefix('月') {
                let day_digits: String = after_yue
                    .chars()
                    .take(2)
                    .take_while(|c| c.is_ascii_digit())
                    .collect();
                if !day_digits.is_empty() {
                    if let Ok(day) = day_digits.parse::<u8>() {
                        let after_day = &after_yue[day_digits.len()..];
                        if (1..=31).contains(&day)
                            && (after_day.starts_with('日') || after_day.starts_with('号'))
                        {
                            return Some(format!("{year:04}-{month:02}-{day:02}"));
                        }
                    }
                }
                return Some(format!("{year:04}-{month:02}"));
            }
            continue;
        }

        let sep = match after_year.chars().next() {
            Some(c @ ('-' | '/' | '.')) => c,
            _ => continue,
        };
        let after_sep1 = &after_year[sep.len_utf8()..];
        let month_digits: String = after_sep1
            .chars()
            .take(2)
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if month_digits.is_empty() {
            continue;
        }
        let month: u8 = match month_digits.parse() {
            Ok(m) if (1..=12).contains(&m) => m,
            _ => continue,
        };
        let after_month = &after_sep1[month_digits.len()..];
        if let Some(after_sep2) = after_month.strip_prefix(sep) {
            let day_digits: String = after_sep2
                .chars()
                .take(2)
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if !day_digits.is_empty() {
                if let Ok(day) = day_digits.parse::<u8>() {
                    let after_day = &after_sep2[day_digits.len()..];
                    let next_is_digit = after_day
                        .chars()
                        .next()
                        .map(|c| c.is_ascii_digit())
                        .unwrap_or(false);
                    if (1..=31).contains(&day) && !next_is_digit {
                        return Some(format!("{year:04}-{month:02}-{day:02}"));
                    }
                }
            }
        }

        let next_is_alnum = after_month
            .chars()
            .next()
            .map(|c| c.is_ascii_alphanumeric())
            .unwrap_or(false);
        if !next_is_alnum {
            return Some(format!("{year:04}-{month:02}"));
        }
    }
    None
}

impl AstNode {
    /// Check the parsed Markdown, not just a generated id. Positions and
    /// enclosing headings are assigned by the destination. A recording date
    /// equal to the event date is intentionally implicit in the grammar.
    pub(crate) fn check_written_node(&self, parsed: &Self) -> Result<()> {
        if self == parsed {
            return Ok(());
        }
        let mut expected = self.clone();
        expected.line_number = parsed.line_number;
        expected.section_heading.clone_from(&parsed.section_heading);
        if &expected == parsed {
            return Ok(());
        }
        expected.content = self.content.trim().to_owned();
        for date in [
            &mut expected.event_time,
            &mut expected.recorded_at,
            &mut expected.invalidated_at,
            &mut expected.revalidated_at,
        ]
        .into_iter()
        .flatten()
        {
            *date = date.trim().trim_start_matches('@').to_owned();
        }
        for entity in &mut expected.entities {
            *entity = entity
                .trim()
                .trim_start_matches('@')
                .trim_start_matches('[')
                .trim_end_matches(']')
                .trim()
                .to_owned();
        }
        for source in &mut expected.sources {
            *source = source.trim().to_owned();
        }
        if expected.recorded_at == expected.event_time && parsed.recorded_at.is_none() {
            expected.recorded_at = None;
        }
        if &expected != parsed {
            return Err(KeystaveError::InvalidInput(format!(
                "Cannot preserve #{} in Markdown. Use a single line of text and separate metadata fields.",
                self.id
            )));
        }
        Ok(())
    }

    fn apply_edge_edit(&mut self, old: &AstNode, edit: &NodeEdit) -> Result<()> {
        let incoming = std::mem::replace(&mut self.edge_groups, old.edge_groups.clone());
        for (relation, target) in &edit.remove_edges {
            let target = normalize_node_id(target);
            if !old.has_edge(*relation, &target) {
                return Err(KeystaveError::InvalidInput(format!(
                    "Edge on #{} changed. Reload before editing it.",
                    old.id
                )));
            }
            for group in &mut self.edge_groups {
                if group.relation == *relation {
                    group.target_ids.retain(|id| *id != target);
                }
            }
        }
        self.edge_groups
            .retain(|group| !group.target_ids.is_empty());
        for group in incoming {
            for target in group.target_ids {
                if self.has_edge(group.relation, &target) {
                    continue;
                }
                if let Some(dest) = self
                    .edge_groups
                    .iter_mut()
                    .find(|g| g.relation == group.relation)
                {
                    dest.target_ids.push(target);
                } else {
                    self.edge_groups.push(InlineEdgeGroup {
                        relation: group.relation,
                        target_ids: vec![target],
                    });
                }
            }
        }
        Ok(())
    }

    fn push_metadata(&mut self, line: &str) -> bool {
        if let Some(group) = parse_inline_edge_line(line) {
            self.edge_groups.push(group);
        } else if let Some(item) = InactiveCause::parse(line) {
            self.inactive_causes.push(item);
        } else if let Some((id, proof)) = parse_cause_proof(line) {
            self.cause_proofs.insert(id, proof);
        } else if let Some((id, citation, stamp)) = parse_cause_source(line) {
            self.cause_sources
                .entry(id.to_owned())
                .or_default()
                .insert(citation.to_owned(), stamp.to_owned());
        } else if let Some(citation) = parse_inline_source_line(line) {
            self.sources.push(citation.to_owned());
        } else {
            return false;
        }
        true
    }

    fn inherit_cause_evidence(&mut self, old: &Self) {
        self.cause_proofs.clear();
        self.cause_sources.clear();
        let inactive: std::collections::HashSet<_> = old
            .inactive_causes
            .iter()
            .map(|r| r.cause.as_str())
            .collect();
        for id in self
            .edge_groups
            .iter()
            .filter(|g| g.relation == EdgeRelation::Causes)
            .flat_map(|g| &g.target_ids)
        {
            if let Some(proof) = old
                .cause_proofs
                .get(id)
                .filter(|_| !inactive.contains(id.as_str()))
            {
                self.cause_proofs.insert(id.clone(), proof.clone());
            }
            if let Some(citations) = old.cause_sources.get(id) {
                self.cause_sources.insert(id.clone(), citations.clone());
            }
        }
        // Keep independent accounts through suspension. An explicit
        // withdrawal or removing the edge retires them as well.
        for item in &self.inactive_causes {
            // Preserve the original event identity, never a live edge. A
            // later confirmation must issue its own evidence.
            if let Some(proof) = old.cause_proofs.get(&item.cause) {
                self.cause_proofs.insert(item.cause.clone(), proof.clone());
            }
            if item.status == CauseStatus::Pending {
                if let Some(citations) = old.cause_sources.get(&item.cause) {
                    self.cause_sources
                        .insert(item.cause.clone(), citations.clone());
                }
            }
        }
    }

    /// Number of nonblank structured rows after this declaration.
    pub(crate) fn metadata_rows(&self) -> usize {
        self.edge_groups.len()
            + self.sources.len()
            + self.inactive_causes.len()
            + self.cause_proofs.len()
            + self
                .cause_sources
                .values()
                .map(BTreeMap::len)
                .sum::<usize>()
    }

    // A reserved identity is not an assertion another note can attest.
    pub(crate) fn can_attest(&self, cause: &str) -> bool {
        self.cause_proofs.contains_key(cause) && self.has_edge(EdgeRelation::Causes, cause)
    }

    pub(crate) fn has_edge(&self, relation: EdgeRelation, id: &str) -> bool {
        self.edge_groups
            .iter()
            .any(|g| g.relation == relation && g.target_ids.iter().any(|target| target == id))
    }

    pub fn effective_event_time(&self) -> Option<String> {
        if let Some(ref et) = self.event_time {
            let trimmed = et.trim().trim_start_matches('@').trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        self.section_heading
            .as_deref()
            .and_then(extract_date_from_section_heading)
    }

    pub fn resolved_edges(&self) -> Vec<ResolvedGraphEdge> {
        let mut out = Vec::new();
        let current_id = normalize_node_id(&self.id);
        for group in &self.edge_groups {
            for raw_ref in &group.target_ids {
                let ref_id = normalize_node_id(raw_ref);
                if ref_id.is_empty() {
                    continue;
                }
                let (source_id, target_id) = match group.relation {
                    EdgeRelation::Causes | EdgeRelation::Supports => (ref_id, current_id.clone()),
                    EdgeRelation::DependsOn
                    | EdgeRelation::Links
                    | EdgeRelation::Falsifies
                    | EdgeRelation::Supersedes => (current_id.clone(), ref_id),
                };
                out.push(ResolvedGraphEdge {
                    source_id,
                    target_id,
                    polarity: group.relation.polarity(),
                    relation: group.relation,
                });
            }
        }
        out
    }

    pub fn to_upsert_node_input(&self) -> UpsertNodeInput {
        let mut causes = Vec::new();
        let mut supports = Vec::new();
        let mut depends_on = Vec::new();
        let mut links = Vec::new();
        let mut falsifies = Vec::new();
        let mut supersedes = Vec::new();
        for eg in &self.edge_groups {
            let formatted: Vec<String> = eg
                .target_ids
                .iter()
                .map(|id| format!("#{}", normalize_node_id(id)))
                .collect();
            match eg.relation {
                EdgeRelation::Causes => causes.extend(formatted),
                EdgeRelation::Supports => supports.extend(formatted),
                EdgeRelation::DependsOn => depends_on.extend(formatted),
                EdgeRelation::Links => links.extend(formatted),
                EdgeRelation::Falsifies => falsifies.extend(formatted),
                EdgeRelation::Supersedes => supersedes.extend(formatted),
            }
        }
        UpsertNodeInput {
            id: normalize_node_id(&self.id),
            kind: normalize_kind(&self.kind),
            maturity: self.maturity,
            event_time: self.event_time.clone(),
            entities: self.entities.clone(),
            is_folded: Some(self.is_folded),
            recorded_at: self.recorded_at.clone(),
            invalidated_at: self.invalidated_at.clone(),
            content: self.content.clone(),
            causes,
            supports,
            depends_on,
            links,
            falsifies,
            supersedes,
            sources: self.sources.clone(),
        }
    }

    pub fn to_markdown_lines(&self) -> Vec<String> {
        let mut parts = Vec::new();
        parts.push(format!(
            "- [{}] #{}",
            normalize_kind(&self.kind),
            normalize_node_id(&self.id)
        ));
        if let Some(ref et) = self.event_time {
            if !et.trim().is_empty() {
                parts.push(format!("@{}", et.trim().trim_start_matches('@')));
            }
        }
        for ent in &self.entities {
            let trimmed = ent
                .trim()
                .trim_start_matches('@')
                .trim_start_matches('[')
                .trim_end_matches(']')
                .trim();
            if !trimmed.is_empty() {
                if trimmed.chars().any(char::is_whitespace)
                    || trimmed.starts_with(|c: char| c.is_ascii_digit())
                {
                    parts.push(format!("@[{trimmed}]"));
                } else {
                    parts.push(format!("@{trimmed}"));
                }
            }
        }

        let mut modifiers = Vec::new();
        if self.is_folded {
            modifiers.push("folded".to_string());
        }
        if let Some(mat) = self.maturity {
            modifiers.push(mat.as_str().to_string());
        }
        if let Some(ref rec) = self.recorded_at {
            let rec_trimmed = rec.trim().trim_start_matches('@');
            let et_trimmed = self
                .event_time
                .as_deref()
                .map(|s| s.trim().trim_start_matches('@'))
                .unwrap_or("");
            if !rec_trimmed.is_empty() && rec_trimmed != et_trimmed {
                modifiers.push(format!("recorded @{rec_trimmed}"));
            }
        }
        match self.status {
            NodeStatus::Falsified => {
                if let Some(ref inv) = self.invalidated_at {
                    if !inv.trim().is_empty() {
                        modifiers
                            .push(format!("falsified @{}", inv.trim().trim_start_matches('@')));
                    } else {
                        modifiers.push("falsified".to_string());
                    }
                } else {
                    modifiers.push("falsified".to_string());
                }
            }
            NodeStatus::Stale => {
                modifiers.push("stale".to_string());
            }
            NodeStatus::Active => {
                if let Some(ref rev) = self.revalidated_at {
                    let rev_trimmed = rev.trim().trim_start_matches('@');
                    if !rev_trimmed.is_empty() {
                        modifiers.push(format!("revalidated @{rev_trimmed}"));
                    } else {
                        modifiers.push("revalidated".to_string());
                    }
                }
            }
        }

        if !modifiers.is_empty() {
            parts.push(format!("({})", modifiers.join(", ")));
        }
        parts.push(self.content.trim().to_string());

        let mut lines = vec![parts.join(" ")];
        for eg in &self.edge_groups {
            if !eg.target_ids.is_empty() {
                lines.push(eg.format_markdown_line());
            }
        }
        for (cause, [left, right]) in &self.cause_proofs {
            lines.push(format!("  - @cause-proof: #{cause} {left} {right}"));
        }
        for (cause, citations) in &self.cause_sources {
            for (citation, stamp) in citations {
                lines.push(format!("  - @cause-source: #{cause} {stamp} {citation}"));
            }
        }
        for inactive in &self.inactive_causes {
            let status = match inactive.status {
                CauseStatus::Pending => "pending",
                CauseStatus::Retired => "retired",
                CauseStatus::Withdrawn => "withdrawn",
            };
            lines.push(format!(
                "  - @cause-review: #{} {status} {}",
                inactive.cause, inactive.revision
            ));
        }
        for src in &self.sources {
            let trimmed = src.trim();
            if !trimmed.is_empty() {
                lines.push(format!("  - @source: {trimmed}"));
            }
        }
        lines
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParsedCaseDoc {
    pub frontmatter: CaseFrontmatter,
    pub nodes: Vec<AstNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrincipleItem {
    pub id: String,
    #[serde(alias = "node_type")]
    pub kind: String,
    pub title: String,
    pub tags: Vec<String>,
    pub derived_from: Vec<String>,
    pub content: String,
    pub line_number: usize,
}

impl PrincipleItem {
    pub(crate) fn canonical(&self) -> Self {
        Self {
            id: normalize_node_id(&self.id),
            kind: if self.kind.trim().is_empty() {
                "principle".to_string()
            } else {
                normalize_kind(&self.kind)
            },
            title: self.title.trim().to_owned(),
            tags: self.tags.clone(),
            derived_from: self
                .derived_from
                .iter()
                .map(|d| format!("#{}", normalize_node_id(d)))
                .collect(),
            content: self.content.trim().to_owned(),
            line_number: 0,
        }
    }

    pub fn to_markdown_lines(&self) -> Vec<String> {
        let item = self.canonical();
        let list = |values: Vec<String>| {
            values
                .into_iter()
                .map(|s| serde_json::Value::String(s).to_string())
                .collect::<Vec<_>>()
                .join(", ")
        };
        vec![
            format!("## [{}] #{} {}", item.kind, item.id, item.title),
            format!("- tags: [{}]", list(item.tags)),
            format!("- derived_from: [{}]", list(item.derived_from)),
            format!("- content: {}", serde_json::Value::String(item.content)),
        ]
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParsedPrinciplesDoc {
    pub frontmatter: PrinciplesFrontmatter,
    pub principles: Vec<PrincipleItem>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WhatIfFrontmatter {
    pub branch: String,
    #[serde(default = "default_track")]
    pub parent: String,
    pub case_id: String,
    #[serde(default)]
    pub pivot: String,
    pub title: String,
    #[serde(default)]
    pub hypothesis: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(flatten, default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, serde_yaml::Value>,
}

impl WhatIfFrontmatter {
    /// Bind older branches to their exact bytes until they have a persistent ID.
    /// Merely reading or editing a hand-authored file must not rewrite its header.
    pub(crate) fn generation_id(&self, content_hash: blake3::Hash) -> String {
        self.extra
            .get("generation_id")
            .and_then(serde_yaml::Value::as_str)
            .filter(|id| uuid::Uuid::parse_str(id).is_ok())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("legacy-{content_hash}"))
    }

    pub fn to_deterministic_yaml_block(&self) -> String {
        let mut lines = vec![
            "---".to_string(),
            format!("branch: \"{}\"", escape_yaml_str(&self.branch)),
            format!("parent: \"{}\"", escape_yaml_str(&self.parent)),
            format!("case_id: \"{}\"", escape_yaml_str(&self.case_id)),
            format!("pivot: \"{}\"", escape_yaml_str(&self.pivot)),
            format!("title: \"{}\"", escape_yaml_str(&self.title)),
            format!("hypothesis: \"{}\"", escape_yaml_str(&self.hypothesis)),
            format!("created_at: \"{}\"", escape_yaml_str(&self.created_at)),
        ];
        for (k, v) in &self.extra {
            if let Ok(rendered) = serde_yaml::to_string(&BTreeMap::from([(k, v)])) {
                let clean = rendered.trim();
                if !clean.is_empty() && clean != "{}" {
                    lines.push(clean.to_string());
                }
            }
        }
        lines.push("---".to_string());
        lines.join("\n")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParsedWhatIfDoc {
    pub frontmatter: WhatIfFrontmatter,
    pub nodes: Vec<AstNode>,
}

/// Tracks fenced code blocks (` ``` ` / `~~~`) and HTML comments (`<!-- ... -->`) so example
/// snippets inside Markdown prose are never parsed as causal nodes.
#[derive(Debug, Default)]
struct FenceScanner {
    active_fence: Option<(char, usize)>,
    in_html_comment: bool,
}

impl FenceScanner {
    fn should_skip_line(&mut self, line: &str) -> bool {
        let trimmed = line.trim_start();

        if let Some((fence_ch, min_len)) = self.active_fence {
            let run = trimmed.chars().take_while(|&c| c == fence_ch).count();
            if run >= min_len && trimmed[run..].trim().is_empty() {
                self.active_fence = None;
            }
            return true;
        }

        if self.in_html_comment {
            if trimmed.contains("-->") {
                self.in_html_comment = false;
            }
            return true;
        }

        for fence_ch in ['`', '~'] {
            let run = trimmed.chars().take_while(|&c| c == fence_ch).count();
            if run >= 3 {
                self.active_fence = Some((fence_ch, run));
                return true;
            }
        }

        if let Some(after_open) = trimmed.strip_prefix("<!--") {
            if !after_open.contains("-->") {
                self.in_html_comment = true;
            }
            return true;
        }

        false
    }
}

fn split_frontmatter(raw: &str) -> Result<(&str, usize, &str)> {
    let trimmed = raw.trim_start_matches('\u{feff}');
    if !trimmed.starts_with("---") {
        return Err(KeystaveError::AstParse {
            line: 1,
            message: "Missing YAML frontmatter opening `---`".to_string(),
        });
    }
    let after_open = &trimmed[3..];
    let after_open = after_open
        .strip_prefix("\r\n")
        .or_else(|| after_open.strip_prefix('\n'))
        .ok_or_else(|| KeystaveError::AstParse {
            line: 1,
            message: "Invalid YAML frontmatter opening line".to_string(),
        })?;

    let mut search_offset = 0;
    while let Some(pos) = after_open[search_offset..].find("\n---") {
        let idx = search_offset + pos;
        let yaml_slice = &after_open[..idx];
        let rest = &after_open[idx + 4..];
        if rest.is_empty() || rest.starts_with('\n') || rest.starts_with("\r\n") {
            let body = rest
                .strip_prefix("\r\n")
                .or_else(|| rest.strip_prefix('\n'))
                .unwrap_or(rest);
            let fm_lines = yaml_slice.bytes().filter(|&b| b == b'\n').count() + 3;
            return Ok((yaml_slice, fm_lines + 1, body));
        }
        search_offset = idx + 4;
    }

    Err(KeystaveError::AstParse {
        line: 1,
        message: "Missing YAML frontmatter closing `---`".to_string(),
    })
}

fn parse_markdown_body_nodes(body: &str, body_start_line: usize) -> Vec<AstNode> {
    let mut nodes: Vec<AstNode> = Vec::new();
    let mut current_section: Option<String> = None;
    let mut scanner = FenceScanner::default();
    let mut last_line_was_node_block = false;

    for (idx, line) in body.lines().enumerate() {
        let line_no = body_start_line + idx;
        if scanner.should_skip_line(line) {
            last_line_was_node_block = false;
            continue;
        }
        let trimmed_end = line.trim_end();

        if let Some(heading) = trimmed_end.strip_prefix("## ") {
            current_section = Some(heading.trim().to_string());
            last_line_was_node_block = false;
            continue;
        }

        if trimmed_end.starts_with("- [") {
            if let Some(node) =
                parse_node_declaration_line(trimmed_end, current_section.clone(), line_no)
            {
                nodes.push(node);
                last_line_was_node_block = true;
                continue;
            }
            last_line_was_node_block = false;
            continue;
        }

        if (trimmed_end.starts_with("  - ") || trimmed_end.starts_with("\t- "))
            && last_line_was_node_block
            && nodes
                .last_mut()
                .is_some_and(|node| node.push_metadata(trimmed_end.trim_start()))
        {
            continue;
        }

        if !trimmed_end.is_empty() {
            last_line_was_node_block = false;
        }
    }

    nodes
}

/// Parses a `cases/*.md` file into `ParsedCaseDoc`.
/// Tolerant by design: fenced code blocks, HTML comments, GFM task lists (`- [ ]` / `- [x]`),
/// and malformed node lines are treated as prose rather than failing the document.
pub fn parse_case_markdown(raw: &str) -> Result<ParsedCaseDoc> {
    let (yaml_str, body_start_line, body) = split_frontmatter(raw)?;
    let frontmatter: CaseFrontmatter = serde_yaml::from_str(yaml_str)?;
    let nodes = parse_markdown_body_nodes(body, body_start_line);
    Ok(ParsedCaseDoc { frontmatter, nodes })
}

/// Parses an incremental `.keystave/what-if/<slug>.md` counterfactual scenario file.
pub fn parse_what_if_markdown(raw: &str) -> Result<ParsedWhatIfDoc> {
    let (yaml_str, body_start_line, body) = split_frontmatter(raw)?;
    let mut frontmatter: WhatIfFrontmatter = serde_yaml::from_str(yaml_str)?;
    frontmatter.pivot = normalize_node_id(&frontmatter.pivot);
    if !frontmatter.branch.starts_with("what-if/") {
        frontmatter.branch = format!("what-if/{}", frontmatter.branch.trim_start_matches('/'));
    }
    if frontmatter.parent.trim().is_empty() {
        frontmatter.parent = "main".to_string();
    }
    let nodes = parse_markdown_body_nodes(body, body_start_line);
    Ok(ParsedWhatIfDoc { frontmatter, nodes })
}

mod branch_metadata;

/// Serializes an incremental `.keystave/what-if/<slug>.md` scenario file deterministically.
pub fn render_what_if_markdown(frontmatter: &WhatIfFrontmatter, nodes: &[AstNode]) -> String {
    let mut lines = vec![frontmatter.to_deterministic_yaml_block(), String::new()];
    lines.push(branch_metadata::banner(frontmatter, "\n"));
    if !nodes.is_empty() {
        lines.push(String::new());
        for node in nodes {
            lines.extend(node.to_markdown_lines());
        }
    }
    format!("{}\n", lines.join("\n"))
}

/// Only rewrite authored step blocks. Their parsed line numbers and counts
/// exclude nearby prose, including indented lists that aren't edges or sources.
pub(crate) fn weave_what_if_steps(
    raw: &str,
    frontmatter: &WhatIfFrontmatter,
    nodes: &[AstNode],
) -> Result<String> {
    let previous = parse_what_if_markdown(raw)?;
    let mut pending: BTreeMap<_, _> = nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut lines = raw.split_inclusive('\n').enumerate().peekable();
    let newline = if raw.trim_start_matches('\u{feff}').starts_with("---\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut out = String::with_capacity(raw.len());
    for old in previous.nodes {
        let updated = pending.remove(old.id.as_str());
        if updated == Some(&old) {
            continue;
        }
        for (idx, line) in lines.by_ref() {
            if idx + 1 == old.line_number {
                break;
            }
            out.push_str(line);
        }
        if let Some(node) = updated {
            let replacement = node.to_markdown_lines();
            if old.edge_groups == node.edge_groups
                && old.sources == node.sources
                && old.inactive_causes == node.inactive_causes
                && old.cause_proofs == node.cause_proofs
                && old.cause_sources == node.cause_sources
            {
                out.push_str(&replacement[0]);
                out.push_str(newline);
                continue;
            }
            out.push_str(&replacement.join(newline));
            out.push_str(newline);
        }
        // The parser allows blank lines between structured rows.
        for _ in 0..old.metadata_rows() {
            while let Some((_, line)) = lines.next_if(|(_, line)| line.trim().is_empty()) {
                out.push_str(line);
            }
            lines.next();
        }
    }
    for (_, line) in lines {
        out.push_str(line);
    }
    for node in nodes.iter().filter(|n| pending.contains_key(n.id.as_str())) {
        if !out.ends_with('\n') {
            out.push_str(newline);
        }
        out.push_str(&node.to_markdown_lines().join(newline));
        out.push_str(newline);
    }
    branch_metadata::patch(out, &previous.frontmatter, frontmatter, newline)
}

fn parse_node_declaration_line(
    line: &str,
    section_heading: Option<String>,
    line_number: usize,
) -> Option<AstNode> {
    let rest = line.strip_prefix("- [")?;
    let close_bracket = rest.find(']')?;
    let raw_bracket = &rest[..close_bracket];

    // GFM task-list checkboxes (`- [ ]`, `- [x]`, `- [X]`) are never causal nodes.
    if matches!(raw_bracket, " " | "x" | "X") {
        return None;
    }

    let kind = normalize_kind(raw_bracket);
    let kind_chars = kind.chars().count();
    if kind.is_empty() || kind_chars > 24 || kind.contains('[') {
        return None;
    }

    let mut cursor = rest[close_bracket + 1..].trim_start();
    if !cursor.starts_with('#') {
        return None;
    }
    let id_end = cursor.find(char::is_whitespace).unwrap_or(cursor.len());
    let id = normalize_node_id(&cursor[1..id_end]);
    if !is_valid_node_id(&id) {
        return None;
    }
    cursor = cursor[id_end..].trim_start();

    let mut event_time: Option<String> = None;
    let mut entities: Vec<String> = Vec::new();
    let mut is_folded = false;
    let mut maturity: Option<NodeMaturity> = None;
    let mut recorded_at: Option<String> = None;
    let mut invalidated_at: Option<String> = None;
    let mut revalidated_at: Option<String> = None;
    let mut status = NodeStatus::Active;

    loop {
        cursor = cursor.trim_start();
        if let Some(after_at_bracket) = cursor.strip_prefix("@[") {
            if let Some(end_bracket) = after_at_bracket.find(']') {
                let ent_val = after_at_bracket[..end_bracket].trim();
                if !ent_val.is_empty() {
                    entities.push(ent_val.to_string());
                    cursor = &after_at_bracket[end_bracket + 1..];
                    continue;
                }
            }
        }

        if cursor.starts_with('@') {
            let token_end = cursor.find(char::is_whitespace).unwrap_or(cursor.len());
            let val = &cursor[1..token_end];
            if !val.is_empty() {
                let first_char = val.chars().next().unwrap();
                if first_char.is_ascii_digit() {
                    event_time = Some(val.to_string());
                } else {
                    entities.push(val.to_string());
                }
            }
            cursor = &cursor[token_end..];
            continue;
        }

        if cursor.starts_with('(') {
            if let Some(close_paren) = cursor.find(')') {
                let inside = &cursor[1..close_paren];
                if try_parse_modifiers(
                    inside,
                    &mut is_folded,
                    &mut maturity,
                    &mut recorded_at,
                    &mut invalidated_at,
                    &mut revalidated_at,
                    &mut status,
                ) {
                    cursor = &cursor[close_paren + 1..];
                    continue;
                }
            }
        }

        break;
    }

    let content = cursor.trim().to_string();

    Some(AstNode {
        id,
        kind,
        event_time,
        entities,
        is_folded,
        maturity,
        recorded_at,
        invalidated_at,
        revalidated_at,
        status,
        content,
        section_heading,
        line_number,
        edge_groups: Vec::new(),
        inactive_causes: Vec::new(),
        cause_proofs: BTreeMap::new(),
        cause_sources: BTreeMap::new(),
        sources: Vec::new(),
    })
}

fn try_parse_modifiers(
    inside: &str,
    is_folded: &mut bool,
    maturity: &mut Option<NodeMaturity>,
    recorded_at: &mut Option<String>,
    invalidated_at: &mut Option<String>,
    revalidated_at: &mut Option<String>,
    status: &mut NodeStatus,
) -> bool {
    let parts: Vec<&str> = inside.split(',').map(|s| s.trim()).collect();
    if parts.is_empty() || parts.iter().any(|p| p.is_empty()) {
        return false;
    }

    let mut temp_folded = *is_folded;
    let mut temp_maturity = *maturity;
    let mut temp_recorded = recorded_at.clone();
    let mut temp_invalidated = invalidated_at.clone();
    let mut temp_revalidated = revalidated_at.clone();
    let mut temp_status = *status;

    for part in parts {
        if part.eq_ignore_ascii_case("folded") {
            temp_folded = true;
        } else if let Some(mat) = NodeMaturity::parse_opt(part) {
            temp_maturity = Some(mat);
        } else if part.eq_ignore_ascii_case("stale") {
            if temp_status != NodeStatus::Falsified {
                temp_status = NodeStatus::Stale;
                temp_revalidated = None;
            }
        } else if part.eq_ignore_ascii_case("revalidated") {
            if temp_status != NodeStatus::Falsified {
                temp_status = NodeStatus::Active;
                temp_revalidated = Some(String::new());
            }
        } else if let Some(date_part) = part.strip_prefix("revalidated") {
            let date_part = date_part.trim();
            if let Some(ts) = date_part.strip_prefix('@') {
                if temp_status != NodeStatus::Falsified {
                    temp_status = NodeStatus::Active;
                    temp_revalidated = Some(ts.trim().to_string());
                }
            } else {
                return false;
            }
        } else if part.eq_ignore_ascii_case("falsified") {
            temp_status = NodeStatus::Falsified;
            temp_revalidated = None;
        } else if let Some(date_part) = part.strip_prefix("falsified") {
            let date_part = date_part.trim();
            if let Some(ts) = date_part.strip_prefix('@') {
                temp_status = NodeStatus::Falsified;
                temp_invalidated = Some(ts.trim().to_string());
                temp_revalidated = None;
            } else {
                return false;
            }
        } else if let Some(date_part) = part.strip_prefix("recorded") {
            let date_part = date_part.trim();
            if let Some(ts) = date_part.strip_prefix('@') {
                temp_recorded = Some(ts.trim().to_string());
            } else {
                return false;
            }
        } else {
            return false;
        }
    }

    *is_folded = temp_folded;
    *maturity = temp_maturity;
    *recorded_at = temp_recorded;
    *invalidated_at = temp_invalidated;
    *revalidated_at = temp_revalidated;
    *status = temp_status;
    true
}

fn parse_inline_edge_line(trimmed: &str) -> Option<InlineEdgeGroup> {
    let body = trimmed.strip_prefix("- ")?.trim();

    let (relation, targets_str) = if let Some(r) = body.strip_prefix("<- causes:") {
        (EdgeRelation::Causes, r)
    } else if let Some(r) = body.strip_prefix("<- supports:") {
        (EdgeRelation::Supports, r)
    } else if let Some(r) = body.strip_prefix("<- depends_on:") {
        (EdgeRelation::DependsOn, r)
    } else if let Some(r) = body.strip_prefix("-> links:") {
        (EdgeRelation::Links, r)
    } else if let Some(r) = body.strip_prefix("! falsifies:") {
        (EdgeRelation::Falsifies, r)
    } else {
        let r = body.strip_prefix("! supersedes:")?;
        (EdgeRelation::Supersedes, r)
    };

    let target_ids: Vec<String> = targets_str
        .split(',')
        .map(normalize_node_id)
        .filter(|s| is_valid_node_id(s))
        .collect();

    if target_ids.is_empty() {
        return None;
    }

    Some(InlineEdgeGroup {
        relation,
        target_ids,
    })
}

/// One-based inclusive ranges shared by tool citations and selected passages.
pub fn source_line_bounds(range: &str, count: usize) -> Result<(usize, usize)> {
    let invalid =
        || KeystaveError::InvalidInput(format!("Invalid source range {range} ({count} lines)"));
    let line = |v: &str| {
        v.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| v.parse::<usize>().ok())
            .flatten()
            .ok_or_else(invalid)
    };
    let rest = range.strip_prefix('L').ok_or_else(invalid)?;
    let (start, end) = rest.split_once('-').unwrap_or((rest, rest));
    let (a, b) = (line(start)?, line(end.strip_prefix('L').unwrap_or(end))?);
    if a == 0 || b < a || b > count {
        return Err(invalid());
    }
    Ok((a, b))
}

/// An additional witness to a directed cause. Keep the entire citation,
/// including any spaces in the source path, as the identity of the passage.
pub(crate) fn parse_cause_source(line: &str) -> Option<(&str, &str, &str)> {
    let rest = line.strip_prefix("- @cause-source: ")?.trim_start();
    let (id, rest) = rest.strip_prefix('#')?.split_once(char::is_whitespace)?;
    let (stamp, rest) = rest.trim_start().split_once(char::is_whitespace)?;
    let citation = rest.trim_start();
    let (path, range) = citation.strip_prefix("sources/")?.rsplit_once('#')?;
    (is_valid_node_id(id)
        && blake3::Hash::from_hex(stamp).is_ok()
        && !path.is_empty()
        && source_line_bounds(range, usize::MAX).is_ok())
    .then_some((id, citation, stamp))
}

pub(crate) fn parse_inline_source_line(trimmed: &str) -> Option<&str> {
    let body = trimmed.strip_prefix("- ")?.trim();
    let raw = body
        .strip_prefix("@source:")
        .or_else(|| body.strip_prefix("source:"))?;
    let cleaned = raw.trim();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Parses a `principles/*.md` file into `ParsedPrinciplesDoc`.
pub fn parse_principles_markdown(raw: &str) -> Result<ParsedPrinciplesDoc> {
    parse_principles_with_fields(raw, |_, _| {})
}

// Identify field lines during the same scan that collects the values. A
// fenced example or malformed list belongs to the author, not the record.
fn parse_principles_with_fields(
    raw: &str,
    mut field: impl FnMut(&str, usize),
) -> Result<ParsedPrinciplesDoc> {
    let (yaml_str, body_start_line, body) = split_frontmatter(raw)?;
    let frontmatter: PrinciplesFrontmatter = serde_yaml::from_str(yaml_str)?;

    let mut principles: Vec<PrincipleItem> = Vec::new();
    let mut current: Option<PrincipleItem> = None;
    let mut scanner = FenceScanner::default();

    for (idx, line) in body.lines().enumerate() {
        let line_no = body_start_line + idx;
        if scanner.should_skip_line(line) {
            continue;
        }
        let trimmed = line.trim();

        if let Some(rest) = trimmed.strip_prefix("## [") {
            if let Some(prev) = current.take() {
                principles.push(prev);
            }
            if let Some(close_bracket) = rest.find(']') {
                let kind = normalize_kind(&rest[..close_bracket]);
                let after_type = rest[close_bracket + 1..].trim_start();
                if let Some(after_hash) = after_type.strip_prefix('#') {
                    let id_end = after_hash
                        .find(char::is_whitespace)
                        .unwrap_or(after_hash.len());
                    let id = normalize_node_id(&after_hash[..id_end]);
                    if is_valid_node_id(&id) {
                        let title = after_hash[id_end..].trim().to_string();
                        current = Some(PrincipleItem {
                            id,
                            kind,
                            title,
                            tags: Vec::new(),
                            derived_from: Vec::new(),
                            content: String::new(),
                            line_number: line_no,
                        });
                    }
                }
            }
            continue;
        }

        if let Some(ref mut item) = current {
            if let Some(tags_raw) = trimmed.strip_prefix("- tags:") {
                if let Ok(parsed) = serde_yaml::from_str::<Vec<String>>(tags_raw.trim()) {
                    item.tags = parsed;
                    field(&item.id, line_no);
                }
            } else if let Some(df_raw) = trimmed.strip_prefix("- derived_from:") {
                if let Ok(parsed) = serde_yaml::from_str::<Vec<String>>(df_raw.trim()) {
                    item.derived_from = parsed;
                    field(&item.id, line_no);
                }
            } else if let Some(content_raw) = trimmed.strip_prefix("- content:") {
                field(&item.id, line_no);
                let value = content_raw.trim();
                item.content = serde_json::from_str::<String>(value)
                    .unwrap_or_else(|_| value.trim_matches('"').to_string());
            }
        }
    }

    if let Some(prev) = current.take() {
        principles.push(prev);
    }

    Ok(ParsedPrinciplesDoc {
        frontmatter,
        principles,
    })
}

/// Losslessly weaves new or updated `PrincipleItem` entries into a `principles/*.md` document.
pub fn weave_upsert_into_principles_markdown(
    existing_raw: Option<&str>,
    principles_set: &str,
    items: &[PrincipleItem],
) -> Result<String> {
    let mut pending = BTreeMap::new();
    for item in items {
        let id = normalize_node_id(&item.id);
        if !is_valid_node_id(&id)
            || item.title.contains(['\n', '\r'])
            || item.kind.contains(['\n', '\r', ']'])
            || pending.insert(id.clone(), item).is_some()
        {
            return Err(KeystaveError::InvalidInput(format!(
                "Invalid or duplicate principle #{id}. Use a unique ID and a single-line title and kind."
            )));
        }
    }
    let newline = if existing_raw
        .is_some_and(|raw| raw.trim_start_matches('\u{feff}').starts_with("---\r\n"))
    {
        "\r\n"
    } else {
        "\n"
    };
    let mut out = String::new();
    if let Some(raw) = existing_raw {
        let mut fields = std::collections::BTreeSet::new();
        let original = parse_principles_with_fields(raw, |id, line| {
            if pending.contains_key(id) {
                fields.insert(line);
            }
        })?;
        let mut headings = BTreeMap::new();
        for old in original.principles {
            if let Some(item) = pending.remove(&old.id) {
                headings.insert(old.line_number, item);
            }
        }
        for (idx, line) in raw.split_inclusive('\n').enumerate() {
            if let Some(item) = headings.get(&(idx + 1)) {
                out.push_str(&item.to_markdown_lines().join(newline));
                out.push_str(newline);
            } else if !fields.contains(&(idx + 1)) {
                out.push_str(line);
            }
        }
    } else {
        out = format!(
            "---\nprinciples_set: \"{}\"\n---\n\n# 核心经验与决策原则库\n",
            escape_yaml_str(principles_set)
        );
    }
    for item in items
        .iter()
        .filter(|item| pending.contains_key(&normalize_node_id(&item.id)))
    {
        if !out.ends_with('\n') {
            out.push_str(newline);
        }
        if !out.ends_with(&format!("{newline}{newline}")) {
            out.push_str(newline);
        }
        out.push_str(&item.to_markdown_lines().join(newline));
        out.push_str(newline);
    }
    Ok(out)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CaseMetaPatch {
    pub title: Option<String>,
    pub track: Option<String>,
    pub tags: Option<Vec<String>>,
    pub status: Option<String>,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpsertNodeInput {
    pub id: String,
    #[serde(alias = "node_type")]
    pub kind: String,
    #[serde(default)]
    pub event_time: Option<String>,
    #[serde(default)]
    pub entities: Vec<String>,
    #[serde(default)]
    pub is_folded: Option<bool>,
    #[serde(default)]
    pub maturity: Option<NodeMaturity>,
    #[serde(default)]
    pub recorded_at: Option<String>,
    #[serde(default)]
    pub invalidated_at: Option<String>,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub causes: Vec<String>,
    #[serde(default)]
    pub supports: Vec<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    #[serde(default)]
    pub links: Vec<String>,
    #[serde(default)]
    pub falsifies: Vec<String>,
    #[serde(default)]
    pub supersedes: Vec<String>,
    #[serde(default)]
    pub sources: Vec<String>,
}

/// Presence information for an incremental edit. The wire format of a full
/// upsert uses empty lists as defaults, so it cannot by itself express clears.
#[derive(Debug, Clone, Default)]
pub struct NodeEdit {
    pub require_existing: bool,
    pub expected_branch_generation: Option<String>,
    /// Opening values for fields the inspector always sends, even on a metadata-only edit.
    pub expected_content: Option<String>,
    pub expected_kind: Option<String>,
    pub clear_event_time: bool,
    pub replace_entities: bool,
    pub replace_sources: bool,
    /// Only explicitly removed edges are deleted, including on filtered scenes.
    pub remove_edges: Vec<(EdgeRelation, String)>,
}

impl UpsertNodeInput {
    pub(crate) fn into_merged_ast_node(
        mut self,
        default_maturity: NodeMaturity,
        section_heading: Option<String>,
        existing: Option<&AstNode>,
        edit: Option<&NodeEdit>,
        allow_replace_edges: bool,
        inactive: Option<&[InactiveCause]>,
    ) -> Result<AstNode> {
        self.recorded_at = crate::resolve_recorded_at(
            self.recorded_at.take(),
            existing.map(|node| node.recorded_at.clone()),
        );
        let Some(old) = existing else {
            if edit.is_some_and(|patch| patch.require_existing || !patch.remove_edges.is_empty()) {
                return Err(KeystaveError::InvalidInput(format!(
                    "Cannot edit missing node #{}",
                    self.id
                )));
            }
            return Ok(self.into_ast_node(default_maturity, section_heading));
        };
        if edit.is_some_and(|patch| {
            patch
                .expected_content
                .as_ref()
                .is_some_and(|text| text != &old.content)
                || patch
                    .expected_kind
                    .as_ref()
                    .is_some_and(|kind| kind != &old.kind)
        }) {
            return Err(KeystaveError::InvalidInput(format!(
                "Write conflict: #{} changed since the editor opened. Reopen the node and review the changes.", self.id
            )));
        }
        if edit.is_some_and(|patch| patch.clear_event_time) {
            self.event_time = None;
        } else if self.event_time.is_none() {
            self.event_time.clone_from(&old.event_time);
        }
        if self.entities.is_empty() && !edit.is_some_and(|patch| patch.replace_entities) {
            self.entities.clone_from(&old.entities);
        }
        if self.sources.is_empty() && !edit.is_some_and(|patch| patch.replace_sources) {
            self.sources.clone_from(&old.sources);
        }
        self.is_folded.get_or_insert(old.is_folded);
        let inherit_maturity = self.maturity.is_none();
        let mut node = self.into_ast_node(default_maturity, section_heading);
        if inherit_maturity {
            node.maturity = old.maturity;
        }
        // Only invalidation and revalidation may change an existing node's lifecycle.
        node.status = old.status;
        node.invalidated_at.clone_from(&old.invalidated_at);
        node.revalidated_at.clone_from(&old.revalidated_at);

        if let Some(patch) = edit {
            node.apply_edge_edit(old, patch)?;
        } else if !allow_replace_edges
            && old.edge_groups.iter().any(|group| {
                group
                    .target_ids
                    .iter()
                    .any(|id| !node.has_edge(group.relation, id))
            })
        {
            let count: usize = old.edge_groups.iter().map(|g| g.target_ids.len()).sum();
            return Err(KeystaveError::InvalidInput(format!(
                "#{} already exists with {count} edge(s). Repeat all of its edges, or edit its text in place.",
                old.id
            )));
        }
        node.inactive_causes = match inactive {
            Some(decisions) => decisions.to_vec(),
            None => old
                .inactive_causes
                .iter()
                .filter(|item| !node.has_edge(EdgeRelation::Causes, &item.cause))
                .cloned()
                .collect(),
        };
        node.inherit_cause_evidence(old);
        Ok(node)
    }

    pub fn into_ast_node(
        self,
        default_maturity: NodeMaturity,
        section_heading: Option<String>,
    ) -> AstNode {
        let mut edge_groups = Vec::new();
        if !self.causes.is_empty() {
            edge_groups.push(InlineEdgeGroup {
                relation: EdgeRelation::Causes,
                target_ids: self
                    .causes
                    .into_iter()
                    .map(|s| normalize_node_id(&s))
                    .collect(),
            });
        }
        if !self.supports.is_empty() {
            edge_groups.push(InlineEdgeGroup {
                relation: EdgeRelation::Supports,
                target_ids: self
                    .supports
                    .into_iter()
                    .map(|s| normalize_node_id(&s))
                    .collect(),
            });
        }
        if !self.depends_on.is_empty() {
            edge_groups.push(InlineEdgeGroup {
                relation: EdgeRelation::DependsOn,
                target_ids: self
                    .depends_on
                    .into_iter()
                    .map(|s| normalize_node_id(&s))
                    .collect(),
            });
        }
        if !self.links.is_empty() {
            edge_groups.push(InlineEdgeGroup {
                relation: EdgeRelation::Links,
                target_ids: self
                    .links
                    .into_iter()
                    .map(|s| normalize_node_id(&s))
                    .collect(),
            });
        }
        if !self.falsifies.is_empty() {
            edge_groups.push(InlineEdgeGroup {
                relation: EdgeRelation::Falsifies,
                target_ids: self
                    .falsifies
                    .into_iter()
                    .map(|s| normalize_node_id(&s))
                    .collect(),
            });
        }
        if !self.supersedes.is_empty() {
            edge_groups.push(InlineEdgeGroup {
                relation: EdgeRelation::Supersedes,
                target_ids: self
                    .supersedes
                    .into_iter()
                    .map(|s| normalize_node_id(&s))
                    .collect(),
            });
        }

        let status = if self.invalidated_at.is_some() {
            NodeStatus::Falsified
        } else {
            NodeStatus::Active
        };

        let explicit_maturity = self.maturity.filter(|&m| m != default_maturity);

        AstNode {
            id: normalize_node_id(&self.id),
            kind: normalize_kind(&self.kind),
            event_time: self.event_time,
            entities: self.entities,
            is_folded: self.is_folded.unwrap_or(false),
            maturity: explicit_maturity,
            recorded_at: self.recorded_at,
            invalidated_at: self.invalidated_at,
            revalidated_at: None,
            status,
            content: self.content,
            section_heading,
            line_number: 0,
            edge_groups,
            inactive_causes: Vec::new(),
            cause_proofs: BTreeMap::new(),
            cause_sources: BTreeMap::new(),
            sources: self.sources,
        }
    }
}

/// Losslessly weaves new or updated `AstNode`s into an existing (or newly created) case Markdown string.
pub fn weave_upsert_into_case_markdown(
    existing_raw: Option<&str>,
    case_id: &str,
    meta_patch: Option<&CaseMetaPatch>,
    section_heading: Option<&str>,
    nodes_to_upsert: &[AstNode],
) -> Result<String> {
    // The public AST helper predates field-aware patches. Keep its defaults
    // for callers that omit sources and maturity on a rewrite.
    weave_case_nodes(
        existing_raw,
        case_id,
        meta_patch,
        section_heading,
        nodes_to_upsert,
        true,
    )
}

pub(crate) fn weave_case_nodes(
    existing_raw: Option<&str>,
    case_id: &str,
    meta_patch: Option<&CaseMetaPatch>,
    section_heading: Option<&str>,
    nodes_to_upsert: &[AstNode],
    inherit_defaults: bool,
) -> Result<String> {
    let normalized_section = section_heading.map(|s| s.trim().trim_start_matches('#').trim());

    if let Some(raw) = existing_raw {
        let parsed = parse_case_markdown(raw)?;
        let mut fm = parsed.frontmatter;
        let mut fm_dirty = false;
        if let Some(patch) = meta_patch {
            if let Some(ref title) = patch.title {
                fm.title = title.clone();
                fm_dirty = true;
            }
            if let Some(ref track) = patch.track {
                fm.track = track.clone();
                fm_dirty = true;
            }
            if let Some(ref tags) = patch.tags {
                fm.tags = tags.clone();
                fm_dirty = true;
            }
            if let Some(ref status) = patch.status {
                fm.status = status.clone();
                fm_dirty = true;
            }
            if let Some(ref summary) = patch.summary {
                fm.summary = summary.clone();
                fm_dirty = true;
            }
        }

        let (_, body_start, body) = split_frontmatter(raw)?;
        let newline = if raw.trim_start_matches('\u{feff}').starts_with("---\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        let mut out = if fm_dirty {
            fm.to_deterministic_yaml_block().replace('\n', newline)
        } else {
            // Preserve the original frontmatter including a BOM and comments.
            raw[..raw.len() - body.len()].to_owned()
        };
        if !out.ends_with('\n') {
            out.push_str(newline);
        }

        // Parsed positions already exclude examples inside fences and comments.
        // Resolve against the original document so adding metadata to one node
        // cannot shift the positions of later nodes in a large batch.
        let mut positions = HashMap::with_capacity(parsed.nodes.len());
        for node in &parsed.nodes {
            positions
                .entry(node.id.as_str())
                .or_insert(node.line_number - body_start);
        }
        let mut body_lines: Vec<String> = body.lines().map(str::to_owned).collect();
        let mut replacements = BTreeMap::<usize, (usize, Vec<String>)>::new();
        let mut remaining_new_nodes: Vec<&AstNode> = Vec::new();

        for node in nodes_to_upsert {
            let target_id = normalize_node_id(&node.id);
            if let Some(&start) = positions.get(target_id.as_str()) {
                let end = node_block_end(&body_lines, start);
                let replacement = if inherit_defaults {
                    let mut merged = node.clone();
                    // Preserve sequential defaults for callers of the public AST
                    // helper that supply several edits to the same node.
                    let prior = replacements
                        .get(&start)
                        .map_or(&body_lines[start..end], |(_, lines)| lines.as_slice());
                    if let Some(old) = parse_node_block(prior) {
                        merged.inactive_causes.clone_from(&old.inactive_causes);
                        merged.inherit_cause_evidence(&old);
                        if merged.sources.is_empty() {
                            merged.sources = old.sources;
                        }
                        merged.maturity = merged.maturity.or(old.maturity);
                        merged.status = old.status;
                        merged.invalidated_at = old.invalidated_at;
                        merged.revalidated_at = old.revalidated_at;
                    }
                    merged.to_markdown_lines()
                } else {
                    node.to_markdown_lines()
                };
                replacements.insert(start, (end, replacement));
            } else {
                remaining_new_nodes.push(node);
            }
        }

        if !replacements.is_empty() {
            let mut updated = Vec::with_capacity(body_lines.len());
            let mut original = body_lines.into_iter();
            let mut cursor = 0;
            for (start, (end, replacement)) in replacements {
                updated.extend(original.by_ref().take(start - cursor));
                original.nth(end - start - 1);
                updated.extend(replacement);
                cursor = end;
            }
            updated.extend(original);
            body_lines = updated;
        }

        if !remaining_new_nodes.is_empty() {
            let mut rendered_new_lines: Vec<String> = Vec::new();
            for node in remaining_new_nodes {
                rendered_new_lines.extend(node.to_markdown_lines());
            }

            if let Some(sec_title) = normalized_section {
                if !sec_title.is_empty() {
                    if let Some(insert_idx) = find_section_insert_index(&body_lines, sec_title) {
                        body_lines.splice(insert_idx..insert_idx, rendered_new_lines);
                    } else {
                        if !body_lines.last().map(|l| l.is_empty()).unwrap_or(true) {
                            body_lines.push(String::new());
                        }
                        body_lines.push(format!("## {sec_title}"));
                        body_lines.extend(rendered_new_lines);
                    }
                } else {
                    body_lines.extend(rendered_new_lines);
                }
            } else {
                body_lines.extend(rendered_new_lines);
            }
        }

        out.push_str(&body_lines.join(newline));
        if !out.ends_with('\n') {
            out.push_str(newline);
        }
        Ok(out)
    } else {
        let title = meta_patch
            .and_then(|p| p.title.clone())
            .unwrap_or_else(|| case_id.to_string());
        let track = meta_patch
            .and_then(|p| p.track.clone())
            .unwrap_or_else(default_track);
        let tags = meta_patch.and_then(|p| p.tags.clone()).unwrap_or_default();
        let status = meta_patch
            .and_then(|p| p.status.clone())
            .unwrap_or_else(default_status);
        let summary = meta_patch
            .and_then(|p| p.summary.clone())
            .unwrap_or_default();

        let fm = CaseFrontmatter {
            case_id: case_id.to_string(),
            title: title.clone(),
            track,
            tags,
            status,
            summary,
            extra: BTreeMap::new(),
        };

        let sec_title = normalized_section
            .filter(|s| !s.is_empty())
            .unwrap_or("Timeline");

        let mut lines = Vec::new();
        lines.push(fm.to_deterministic_yaml_block());
        lines.push(String::new());
        lines.push(format!("# {title}"));
        lines.push(String::new());
        lines.push(format!("## {sec_title}"));
        for node in nodes_to_upsert {
            lines.extend(node.to_markdown_lines());
        }

        let mut out = lines.join("\n");
        out.push('\n');
        Ok(out)
    }
}

/// Removes a node by ID from a case Markdown document and optionally rewrites incoming edges pointing
/// to `removed_id` so they point to `replacement_target_id` instead (used by principle promotion).
pub fn remove_or_redirect_node_in_case_markdown(
    existing_raw: &str,
    removed_id: &str,
    replacement_target_id: Option<&str>,
) -> Result<String> {
    let (orig_yaml, _, body) = split_frontmatter(existing_raw)?;
    let mut body_lines: Vec<String> = body.lines().map(|l| l.to_string()).collect();
    let norm_removed = normalize_node_id(removed_id);

    if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, &norm_removed) {
        body_lines.drain(start_idx..end_idx);
    }

    if let Some(new_target_raw) = replacement_target_id {
        let norm_new = normalize_node_id(new_target_raw);
        // Rewrite remaining nodes that referenced `norm_removed`
        let parsed_after =
            parse_case_markdown(&format!("---\n{orig_yaml}\n---\n{}", body_lines.join("\n")))?;
        for node in parsed_after.nodes {
            let mut changed = false;
            let mut updated_node = node.clone();
            for eg in &mut updated_node.edge_groups {
                for tid in &mut eg.target_ids {
                    if normalize_node_id(tid) == norm_removed {
                        *tid = norm_new.clone();
                        changed = true;
                    }
                }
            }
            if changed {
                updated_node.cause_proofs.remove(&norm_removed);
                updated_node.cause_sources.remove(&norm_removed);
                if let Some((s, e)) = find_node_line_span(&body_lines, &updated_node.id) {
                    body_lines.splice(s..e, updated_node.to_markdown_lines());
                }
            }
        }
    }

    let mut out = format!("---\n{orig_yaml}\n---\n{}", body_lines.join("\n"));
    if !out.ends_with('\n') {
        out.push('\n');
    }
    Ok(out)
}

pub fn weave_invalidation_into_case_markdown(
    existing_raw: &str,
    target_node_id: &str,
    invalidated_at: &str,
    falsified_by_node_id: Option<&str>,
    stale_node_ids: &[String],
) -> Result<String> {
    let (orig_yaml, _, body) = split_frontmatter(existing_raw)?;
    let mut body_lines: Vec<String> = body.lines().map(|l| l.to_string()).collect();

    let norm_target = normalize_node_id(target_node_id);
    let norm_stale: Vec<String> = stale_node_ids
        .iter()
        .map(|s| normalize_node_id(s))
        .collect();

    if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, &norm_target) {
        if let Some(mut node) = parse_node_block(&body_lines[start_idx..end_idx]) {
            node.status = NodeStatus::Falsified;
            node.invalidated_at = Some(invalidated_at.trim().trim_start_matches('@').to_string());
            node.revalidated_at = None;
            let replaced = node.to_markdown_lines();
            body_lines.splice(start_idx..end_idx, replaced);
        }
    }

    if let Some(by_raw) = falsified_by_node_id {
        let norm_by = normalize_node_id(by_raw);
        if !norm_by.is_empty() {
            if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, &norm_by) {
                if let Some(mut by_node) = parse_node_block(&body_lines[start_idx..end_idx]) {
                    let mut added = false;
                    for eg in &mut by_node.edge_groups {
                        if eg.relation == EdgeRelation::Falsifies {
                            if !eg
                                .target_ids
                                .iter()
                                .any(|t| normalize_node_id(t) == norm_target)
                            {
                                eg.target_ids.push(norm_target.clone());
                            }
                            added = true;
                            break;
                        }
                    }
                    if !added {
                        by_node.edge_groups.push(InlineEdgeGroup {
                            relation: EdgeRelation::Falsifies,
                            target_ids: vec![norm_target.clone()],
                        });
                    }
                    let replaced = by_node.to_markdown_lines();
                    body_lines.splice(start_idx..end_idx, replaced);
                }
            }
        }
    }

    for stale_id in &norm_stale {
        if stale_id == &norm_target {
            continue;
        }
        if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, stale_id) {
            if let Some(mut stale_node) = parse_node_block(&body_lines[start_idx..end_idx]) {
                if stale_node.status == NodeStatus::Active {
                    stale_node.status = NodeStatus::Stale;
                    stale_node.revalidated_at = None;
                    let replaced = stale_node.to_markdown_lines();
                    body_lines.splice(start_idx..end_idx, replaced);
                }
            }
        }
    }

    let mut out = format!("---\n{orig_yaml}\n---\n{}", body_lines.join("\n"));
    if !out.ends_with('\n') {
        out.push('\n');
    }
    Ok(out)
}

pub fn weave_revalidation_into_case_markdown(
    existing_raw: &str,
    target_node_id: &str,
    revalidated_at: &str,
    cleared_downstream_ids: &[String],
) -> Result<String> {
    let (orig_yaml, _, body) = split_frontmatter(existing_raw)?;
    let mut body_lines: Vec<String> = body.lines().map(|l| l.to_string()).collect();

    let norm_target = normalize_node_id(target_node_id);
    let clean_date = revalidated_at.trim().trim_start_matches('@').to_string();

    if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, &norm_target) {
        if let Some(mut node) = parse_node_block(&body_lines[start_idx..end_idx]) {
            node.status = NodeStatus::Active;
            node.invalidated_at = None;
            node.revalidated_at = Some(clean_date);
            let replaced = node.to_markdown_lines();
            body_lines.splice(start_idx..end_idx, replaced);
        }
    }

    for cid in cleared_downstream_ids {
        let norm_cid = normalize_node_id(cid);
        if norm_cid == norm_target {
            continue;
        }
        if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, &norm_cid) {
            if let Some(mut child_node) = parse_node_block(&body_lines[start_idx..end_idx]) {
                if child_node.status == NodeStatus::Stale {
                    child_node.status = NodeStatus::Active;
                    let replaced = child_node.to_markdown_lines();
                    body_lines.splice(start_idx..end_idx, replaced);
                }
            }
        }
    }

    let mut out = format!("---\n{orig_yaml}\n---\n{}", body_lines.join("\n"));
    if !out.ends_with('\n') {
        out.push('\n');
    }
    Ok(out)
}

fn parse_node_block(block_lines: &[String]) -> Option<AstNode> {
    if block_lines.is_empty() {
        return None;
    }
    let mut node = parse_node_declaration_line(block_lines[0].trim_end(), None, 1)?;
    for line in &block_lines[1..] {
        let trimmed = line.trim_end();
        if trimmed.starts_with("  - ") || trimmed.starts_with("\t- ") {
            node.push_metadata(trimmed.trim_start());
        }
    }
    Some(node)
}

fn find_node_line_span(lines: &[String], target_id: &str) -> Option<(usize, usize)> {
    let mut scanner = FenceScanner::default();
    for (idx, line) in lines.iter().enumerate() {
        if scanner.should_skip_line(line) {
            continue;
        }
        let trimmed = line.trim_end();
        if trimmed.starts_with("- [") {
            if let Some(node) = parse_node_declaration_line(trimmed, None, idx + 1) {
                if node.id == target_id {
                    return Some((idx, node_block_end(lines, idx)));
                }
            }
        }
    }
    None
}

fn node_block_end(lines: &[String], start: usize) -> usize {
    let mut end = start + 1;
    // Match the parser: blank lines may separate metadata, but
    // an ordinary indented list item is prose outside this block.
    for (i, next) in lines.iter().enumerate().skip(start + 1) {
        let next = next.trim_end();
        if next.is_empty() {
            continue;
        }
        if !(next.starts_with("  - ") || next.starts_with("\t- "))
            || (parse_inline_edge_line(next.trim_start()).is_none()
                && parse_inline_source_line(next.trim_start()).is_none()
                && parse_cause_proof(next.trim_start()).is_none()
                && parse_cause_source(next.trim_start()).is_none()
                && InactiveCause::parse(next.trim_start()).is_none())
        {
            break;
        }
        end = i + 1;
    }
    end
}

fn find_section_insert_index(lines: &[String], section_title: &str) -> Option<usize> {
    let mut in_target_section = false;
    let mut last_non_empty_in_section = 0;
    let mut scanner = FenceScanner::default();

    for (idx, line) in lines.iter().enumerate() {
        if scanner.should_skip_line(line) {
            if in_target_section {
                last_non_empty_in_section = idx + 1;
            }
            continue;
        }
        let trimmed = line.trim_end();
        if let Some(h) = trimmed.strip_prefix("## ") {
            if in_target_section {
                return Some(last_non_empty_in_section);
            }
            if h.trim().eq_ignore_ascii_case(section_title) {
                in_target_section = true;
                last_non_empty_in_section = idx + 1;
            }
        } else if in_target_section && !trimmed.is_empty() {
            last_non_empty_in_section = idx + 1;
        }
    }

    if in_target_section {
        Some(last_non_empty_in_section)
    } else {
        None
    }
}

#[cfg(test)]
mod batch_case_tests {
    use super::*;

    #[test]
    fn an_endpoint_proof_accepts_one_optional_observation() {
        let claim = "a".repeat(64);
        let point = "b".repeat(64);
        let separate = EndpointProof::with_observation(&claim, &point);
        let line = format!("- @cause-proof: #a {claim} {separate}");
        let (_, [left, right]) = parse_cause_proof(&line).unwrap();
        assert_eq!(EndpointProof::parse(&left).unwrap().observation, None);
        let endpoint = EndpointProof::parse(&right).unwrap();
        assert_eq!(endpoint.claim, claim);
        assert_eq!(endpoint.observation, Some(point.as_str()));
        assert!(parse_cause_proof(&format!("{line}+{point}")).is_none());
        assert!(parse_cause_proof(&line[..line.len() - 1]).is_none());
    }

    #[test]
    fn cause_sources_follow_only_their_original_directed_edge() {
        let hash = "a".repeat(64);
        let original = format!(
            "---
case_id: case
title: Test
---
- [fact] #a First
- [fact] #b Second
- [fact] #c Effect
  - <- causes: #a, #b
  - @cause-proof: #a {hash} {hash}
  - @cause-source: #a {hash} sources/log 1.md#L3
  - @cause-source: #a {hash} sources/log 1.md#L5-L7
  - @cause-source: #b {hash} sources/log 2.md#L1
  - @source: sources/main.md#L1
  - prose
"
        );
        let doc = parse_case_markdown(&original).unwrap();
        let legacy = serde_json::to_value(&doc.nodes[0]).unwrap();
        assert!(legacy.get("cause_sources").is_none());
        assert_eq!(
            serde_json::from_value::<AstNode>(legacy).unwrap(),
            doc.nodes[0]
        );
        let old = &doc.nodes[2];
        assert_eq!(old.metadata_rows(), 6);
        assert_eq!(old.cause_sources["a"].len(), 2);
        assert_eq!(old.cause_sources["a"]["sources/log 1.md#L3"], hash);
        assert_eq!(old.sources, ["sources/main.md#L1"]);

        let mut edited = old.clone();
        edited.content = "Revised".into();
        edited.cause_sources.clear();
        let kept = weave_upsert_into_case_markdown(Some(&original), "case", None, None, &[edited])
            .unwrap();
        assert_eq!(kept, original.replace("Effect", "Revised"));
        let mut input = old.to_upsert_node_input();
        input.causes.retain(|id| normalize_node_id(id) != "a");
        let updated = input
            .into_merged_ast_node(NodeMaturity::Working, None, Some(old), None, true, None)
            .unwrap();
        assert!(updated.cause_proofs.is_empty());
        assert_eq!(updated.cause_sources.len(), 1);
        assert_eq!(updated.cause_sources["b"], old.cause_sources["b"]);
        let redirect =
            remove_or_redirect_node_in_case_markdown(&original, "a", Some("replacement")).unwrap();
        let parsed = parse_case_markdown(&redirect).unwrap();
        assert_eq!(
            parsed.nodes.last().unwrap().cause_sources,
            updated.cause_sources
        );
    }

    #[test]
    fn out_of_order_replacements_leave_examples_prose_and_blank_lines_intact() {
        let original = concat!(
            "\u{feff}---\n# keep this comment\ntitle: Example\ncase_id: c1\n---\n",
            "## Notes\n~~~md\n- [fact] #a Example\n~~~\n",
            "<!--\n- [fact] #b Example\n-->\n",
            "- [fact] #a Original\n\n  - @source: sources/a.md#L1\n",
            "\n  - prose\n- [ ] task\n",
            "- [fact] #b Old result\n  - <- causes: #a\n",
            "\n## Other\nKeep this section.\n",
        )
        .replace('\n', "\r\n");
        let parsed = parse_case_markdown(&original).unwrap();
        let mut a = parsed.nodes[0].clone();
        a.content = "First".into();
        a.sources.push("sources/a.md#L3".into());
        let mut b = parsed.nodes[1].clone();
        b.content = "Second".into();
        b.edge_groups.clear();
        let mut c = b.clone();
        c.id = "c".into();
        c.content = "New".into();
        let actual = weave_case_nodes(
            Some(&original),
            "c1",
            None,
            Some("Notes"),
            &[b, c, a],
            false,
        )
        .unwrap();
        let expected = original
            .replace(
                "Original\r\n\r\n  - @source: sources/a.md#L1",
                "First\r\n  - @source: sources/a.md#L1\r\n  - @source: sources/a.md#L3",
            )
            .replace(
                "Old result\r\n  - <- causes: #a",
                "Second\r\n- [fact] #c New",
            );
        assert_eq!(actual, expected);
    }

    #[test]
    fn repeated_ast_edits_inherit_defaults_from_the_most_recent_edit() {
        let original =
            "---\ncase_id: c1\ntitle: Example\n---\n- [fact] #a (settled, stale) Original\n";
        let mut first = parse_case_markdown(original).unwrap().nodes.remove(0);
        first.sources.push("sources/a.md#L2".into());
        let mut last = first.clone();
        last.id = "#a".into();
        last.sources.clear();
        last.content = "Last".into();
        last.status = NodeStatus::Active;
        last.maturity = None;
        let actual =
            weave_upsert_into_case_markdown(Some(original), "c1", None, None, &[first, last])
                .unwrap();
        assert_eq!(
            actual,
            original.replace("Original", "Last\n  - @source: sources/a.md#L2")
        );
    }
}

#[cfg(test)]
mod section_date_tests {
    use super::*;

    #[test]
    fn extracts_normalized_iso_dates_from_section_headings() {
        assert_eq!(
            extract_date_from_section_heading("2026-04-10 阶段复盘"),
            Some("2026-04-10".to_string())
        );
        assert_eq!(
            extract_date_from_section_heading("@2026-04-10 Benchmark & Root Cause"),
            Some("2026-04-10".to_string())
        );
        assert_eq!(
            extract_date_from_section_heading("2026/4/9 会议纪要"),
            Some("2026-04-09".to_string())
        );
        assert_eq!(
            extract_date_from_section_heading("[2026.04.12] 灰度验证"),
            Some("2026-04-12".to_string())
        );
        assert_eq!(
            extract_date_from_section_heading("2026-04 Benchmark & Root Cause"),
            Some("2026-04".to_string())
        );
        assert_eq!(
            extract_date_from_section_heading("2026年4月10日 复盘"),
            Some("2026-04-10".to_string())
        );
        assert_eq!(
            extract_date_from_section_heading("2026年11月 规划"),
            Some("2026-11".to_string())
        );
        assert_eq!(extract_date_from_section_heading("2026-Q2 Search"), None);
        assert_eq!(extract_date_from_section_heading("Phase 1 Kickoff"), None);
    }

    #[test]
    fn inherits_section_date_without_mutating_markdown_round_trip() {
        let raw = "---\ncase_id: \"c-1\"\ntitle: \"Case 1\"\ntrack: \"main\"\ntags: []\nstatus: \"active\"\nsummary: \"\"\n---\n\n## 2026-04-12 阶段复盘\n- [fact] #f-101 @SearchService 未显式写日期的节点自动继承章节日期\n- [decision] #d-201 @2026-04-15 @SearchService 显式写了日期的节点优先使用行内日期\n## 未归档思考\n- [idea] #i-301 无日期章节下的节点保持未标注时间\n";
        let parsed = parse_case_markdown(raw).unwrap();
        assert_eq!(parsed.nodes.len(), 3);

        assert_eq!(parsed.nodes[0].event_time, None);
        assert_eq!(
            parsed.nodes[0].effective_event_time(),
            Some("2026-04-12".to_string())
        );
        assert_eq!(
            parsed.nodes[0].to_markdown_lines(),
            vec!["- [fact] #f-101 @SearchService 未显式写日期的节点自动继承章节日期".to_string()]
        );

        assert_eq!(
            parsed.nodes[1].effective_event_time(),
            Some("2026-04-15".to_string())
        );
        assert_eq!(parsed.nodes[2].effective_event_time(), None);
    }

    #[test]
    fn skips_code_fences_task_lists_and_malformed_lines_and_parses_bracketed_entities() {
        let raw = r#"---
case_id: "c-tol"
title: "Tolerance"
---

```markdown
- [fact] #fake-in-fence Should be ignored
```

<!--
- [fact] #fake-in-comment Should be ignored
-->

- [ ] #123 GFM unchecked task list
- [x] #456 GFM checked task list
- [note] # Heading-like space after hash does not fail parse
- [fact] #real-01 @2026-06-01 @[New York] (settled) Valid node with spaced entity
"#;
        let parsed = parse_case_markdown(raw).expect("tolerant parse succeeds");
        assert_eq!(parsed.nodes.len(), 1);
        let n = &parsed.nodes[0];
        assert_eq!(n.id, "real-01");
        assert_eq!(n.entities, vec!["New York".to_string()]);
        assert_eq!(n.maturity, Some(NodeMaturity::Settled));
        assert_eq!(
            n.to_markdown_lines(),
            vec![
                "- [fact] #real-01 @2026-06-01 @[New York] (settled) Valid node with spaced entity"
                    .to_string()
            ]
        );
    }
}
