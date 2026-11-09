use serde::{Deserialize, Serialize};

use crate::error::{KeystaveError, Result};

/// Normalizes a node ID by trimming whitespace and stripping an optional leading `#`.
pub fn normalize_node_id(raw: &str) -> String {
    raw.trim().trim_start_matches('#').to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CaseFrontmatter {
    pub case_id: String,
    pub title: String,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_track")]
    pub track: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default)]
    pub summary: String,
}

fn default_mode() -> String {
    "decision_os".to_string()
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
        format!(
            "---\ncase_id: \"{}\"\ntitle: \"{}\"\nmode: \"{}\"\ntrack: \"{}\"\ntags: [{}]\nstatus: \"{}\"\nsummary: \"{}\"\n---",
            escape_yaml_str(&self.case_id),
            escape_yaml_str(&self.title),
            escape_yaml_str(&self.mode),
            escape_yaml_str(&self.track),
            tags_rendered,
            escape_yaml_str(&self.status),
            escape_yaml_str(&self.summary),
        )
    }
}

fn escape_yaml_str(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrinciplesFrontmatter {
    pub principles_set: String,
    #[serde(default = "default_mode")]
    pub mode: String,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AstNode {
    pub id: String,
    pub node_type: String,
    pub event_time: Option<String>,
    pub entities: Vec<String>,
    pub is_folded: bool,
    pub recorded_at: Option<String>,
    pub invalidated_at: Option<String>,
    #[serde(default)]
    pub revalidated_at: Option<String>,
    pub status: NodeStatus,
    pub content: String,
    pub section_heading: Option<String>,
    pub line_number: usize,
    pub edge_groups: Vec<InlineEdgeGroup>,
    #[serde(default)]
    pub sources: Vec<String>,
}

/// Extracts a normalized ISO date (`YYYY-MM-DD` or `YYYY-MM`) from a Markdown `##` section heading
/// when a node inside that section does not declare an inline `@date` token.
/// Supports `YYYY-MM-DD`, `YYYY/MM/DD`, `YYYY.MM.DD`, `YYYY-MM`, `YYYY/MM`, `YYYY.MM`, and `YYYY年M月(D日)?`.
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
    /// Returns the explicit inline `@event_time` if present, or inherits a normalized date (`YYYY-MM-DD` / `YYYY-MM`)
    /// from the enclosing `##` `section_heading` without mutating the raw Markdown line.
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

    /// Expands inline edge declarations on `self` into directed graph edges `(source_id, target_id, polarity, relation)`.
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
                    // `- <- causes: #src` means `src --[CAUSES]-> current_id`
                    EdgeRelation::Causes | EdgeRelation::Supports => (ref_id, current_id.clone()),
                    // `- <- depends_on: #src` means `current_id --[DEPENDS_ON]-> src`
                    // `- -> links: #prin` means `current_id --[LINKS]-> prin`
                    // `- ! falsifies: #old` means `current_id --[FALSIFIES]-> old`
                    // `- ! supersedes: #old` means `current_id --[SUPERSEDES]-> old`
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

    /// Formats the node and its indented inline edges into canonical Markdown lines.
    pub fn to_markdown_lines(&self) -> Vec<String> {
        let mut parts = Vec::new();
        parts.push(format!(
            "- [{}] #{}",
            self.node_type.to_ascii_lowercase(),
            normalize_node_id(&self.id)
        ));
        if let Some(ref et) = self.event_time {
            if !et.trim().is_empty() {
                parts.push(format!("@{}", et.trim().trim_start_matches('@')));
            }
        }
        for ent in &self.entities {
            let trimmed = ent.trim().trim_start_matches('@');
            if !trimmed.is_empty() {
                parts.push(format!("@{trimmed}"));
            }
        }

        let mut modifiers = Vec::new();
        if self.is_folded {
            modifiers.push("folded".to_string());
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
        for src in &self.sources {
            let trimmed = src.trim();
            if !trimmed.is_empty() {
                lines.push(format!("  - @source: {trimmed}"));
            }
        }
        lines
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedCaseDoc {
    pub frontmatter: CaseFrontmatter,
    pub nodes: Vec<AstNode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrincipleItem {
    pub id: String,
    pub node_type: String,
    pub title: String,
    pub tags: Vec<String>,
    pub derived_from: Vec<String>,
    pub content: String,
    pub line_number: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedPrinciplesDoc {
    pub frontmatter: PrinciplesFrontmatter,
    pub principles: Vec<PrincipleItem>,
}

/// Splits a markdown document into `(frontmatter_yaml, body_start_line_1_indexed, body_str)`.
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

    // Find closing `\n---`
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

/// Parses a `cases/*.md` file into `ParsedCaseDoc`.
pub fn parse_case_markdown(raw: &str) -> Result<ParsedCaseDoc> {
    let (yaml_str, body_start_line, body) = split_frontmatter(raw)?;
    let frontmatter: CaseFrontmatter = serde_yaml::from_str(yaml_str)?;

    let mut nodes: Vec<AstNode> = Vec::new();
    let mut current_section: Option<String> = None;

    for (idx, line) in body.lines().enumerate() {
        let line_no = body_start_line + idx;
        let trimmed_end = line.trim_end();

        if let Some(heading) = trimmed_end.strip_prefix("## ") {
            current_section = Some(heading.trim().to_string());
            continue;
        }

        // Check for top-level semantic node `- [<type>] #<id> ...`
        if trimmed_end.starts_with("- [") {
            if let Some(node) =
                parse_node_declaration_line(trimmed_end, current_section.clone(), line_no)?
            {
                nodes.push(node);
                continue;
            }
        }

        // Check for 2-space indented inline edge or @source declaration `  - ...`
        if (trimmed_end.starts_with("  - ") || trimmed_end.starts_with("\t- ")) && !nodes.is_empty()
        {
            let trimmed_start = trimmed_end.trim_start();
            if let Some(edge_group) = parse_inline_edge_line(trimmed_start)? {
                if let Some(last_node) = nodes.last_mut() {
                    last_node.edge_groups.push(edge_group);
                }
            } else if let Some(source_ref) = parse_inline_source_line(trimmed_start) {
                if let Some(last_node) = nodes.last_mut() {
                    last_node.sources.push(source_ref);
                }
            }
        }
    }

    Ok(ParsedCaseDoc { frontmatter, nodes })
}

fn parse_node_declaration_line(
    line: &str,
    section_heading: Option<String>,
    line_number: usize,
) -> Result<Option<AstNode>> {
    let rest = match line.strip_prefix("- [") {
        Some(r) => r,
        None => return Ok(None),
    };
    let close_bracket = match rest.find(']') {
        Some(p) => p,
        None => return Ok(None),
    };
    let node_type = rest[..close_bracket].trim().to_ascii_lowercase();
    let mut cursor = rest[close_bracket + 1..].trim_start();

    if !cursor.starts_with('#') {
        return Ok(None);
    }
    let id_end = cursor.find(char::is_whitespace).unwrap_or(cursor.len());
    let id = normalize_node_id(&cursor[1..id_end]);
    if id.is_empty() {
        return Err(KeystaveError::AstParse {
            line: line_number,
            message: "Empty node ID after `#`".to_string(),
        });
    }
    cursor = cursor[id_end..].trim_start();

    let mut event_time: Option<String> = None;
    let mut entities: Vec<String> = Vec::new();
    let mut is_folded = false;
    let mut recorded_at: Option<String> = None;
    let mut invalidated_at: Option<String> = None;
    let mut revalidated_at: Option<String> = None;
    let mut status = NodeStatus::Active;

    // Loop over leading `@...` tokens and `(...)` modifier groups
    loop {
        cursor = cursor.trim_start();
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

    Ok(Some(AstNode {
        id,
        node_type,
        event_time,
        entities,
        is_folded,
        recorded_at,
        invalidated_at,
        revalidated_at,
        status,
        content,
        section_heading,
        line_number,
        edge_groups: Vec::new(),
        sources: Vec::new(),
    }))
}

fn try_parse_modifiers(
    inside: &str,
    is_folded: &mut bool,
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
    let mut temp_recorded = recorded_at.clone();
    let mut temp_invalidated = invalidated_at.clone();
    let mut temp_revalidated = revalidated_at.clone();
    let mut temp_status = *status;

    for part in parts {
        if part.eq_ignore_ascii_case("folded") {
            temp_folded = true;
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
    *recorded_at = temp_recorded;
    *invalidated_at = temp_invalidated;
    *revalidated_at = temp_revalidated;
    *status = temp_status;
    true
}

fn parse_inline_edge_line(trimmed: &str) -> Result<Option<InlineEdgeGroup>> {
    let body = match trimmed.strip_prefix("- ") {
        Some(b) => b.trim(),
        None => return Ok(None),
    };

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
    } else if let Some(r) = body.strip_prefix("! supersedes:") {
        (EdgeRelation::Supersedes, r)
    } else {
        return Ok(None);
    };

    let target_ids: Vec<String> = targets_str
        .split(',')
        .map(normalize_node_id)
        .filter(|s| !s.is_empty())
        .collect();

    if target_ids.is_empty() {
        return Ok(None);
    }

    Ok(Some(InlineEdgeGroup {
        relation,
        target_ids,
    }))
}

fn parse_inline_source_line(trimmed: &str) -> Option<String> {
    let body = trimmed.strip_prefix("- ")?.trim();
    let raw = body
        .strip_prefix("@source:")
        .or_else(|| body.strip_prefix("source:"))?;
    let cleaned = raw.trim();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned.to_string())
    }
}

/// Parses a `principles/*.md` file into `ParsedPrinciplesDoc`.
pub fn parse_principles_markdown(raw: &str) -> Result<ParsedPrinciplesDoc> {
    let (yaml_str, body_start_line, body) = split_frontmatter(raw)?;
    let frontmatter: PrinciplesFrontmatter = serde_yaml::from_str(yaml_str)?;

    let mut principles: Vec<PrincipleItem> = Vec::new();
    let mut current: Option<PrincipleItem> = None;

    for (idx, line) in body.lines().enumerate() {
        let line_no = body_start_line + idx;
        let trimmed = line.trim();

        // Check `## [principle] #prin-001 Title`
        if let Some(rest) = trimmed.strip_prefix("## [") {
            if let Some(prev) = current.take() {
                principles.push(prev);
            }
            if let Some(close_bracket) = rest.find(']') {
                let node_type = rest[..close_bracket].trim().to_ascii_lowercase();
                let after_type = rest[close_bracket + 1..].trim_start();
                if let Some(after_hash) = after_type.strip_prefix('#') {
                    let id_end = after_hash
                        .find(char::is_whitespace)
                        .unwrap_or(after_hash.len());
                    let id = normalize_node_id(&after_hash[..id_end]);
                    let title = after_hash[id_end..].trim().to_string();
                    current = Some(PrincipleItem {
                        id,
                        node_type,
                        title,
                        tags: Vec::new(),
                        derived_from: Vec::new(),
                        content: String::new(),
                        line_number: line_no,
                    });
                }
            }
            continue;
        }

        if let Some(ref mut item) = current {
            if let Some(tags_raw) = trimmed.strip_prefix("- tags:") {
                if let Ok(parsed) = serde_yaml::from_str::<Vec<String>>(tags_raw.trim()) {
                    item.tags = parsed;
                }
            } else if let Some(df_raw) = trimmed.strip_prefix("- derived_from:") {
                if let Ok(parsed) = serde_yaml::from_str::<Vec<String>>(df_raw.trim()) {
                    item.derived_from = parsed;
                }
            } else if let Some(content_raw) = trimmed.strip_prefix("- content:") {
                item.content = content_raw.trim().trim_matches('"').to_string();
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

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CaseMetaPatch {
    pub title: Option<String>,
    pub mode: Option<String>,
    pub track: Option<String>,
    pub tags: Option<Vec<String>>,
    pub status: Option<String>,
    pub summary: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpsertNodeInput {
    pub id: String,
    pub node_type: String,
    #[serde(default)]
    pub event_time: Option<String>,
    #[serde(default)]
    pub entities: Vec<String>,
    #[serde(default)]
    pub is_folded: Option<bool>,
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

impl UpsertNodeInput {
    pub fn into_ast_node(self, default_folded: bool, section_heading: Option<String>) -> AstNode {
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

        AstNode {
            id: normalize_node_id(&self.id),
            node_type: self.node_type.to_ascii_lowercase(),
            event_time: self.event_time,
            entities: self.entities,
            is_folded: self.is_folded.unwrap_or(default_folded),
            recorded_at: self.recorded_at,
            invalidated_at: self.invalidated_at,
            revalidated_at: None,
            status,
            content: self.content,
            section_heading,
            line_number: 0,
            edge_groups,
            sources: self.sources,
        }
    }
}

/// Losslessly weaves new or updated `AstNode`s into an existing (or newly created) case Markdown string.
/// Preserves existing frontmatter formatting (unless patched), headings, comments, and 2-space indentation.
pub fn weave_upsert_into_case_markdown(
    existing_raw: Option<&str>,
    case_id: &str,
    meta_patch: Option<&CaseMetaPatch>,
    section_heading: Option<&str>,
    nodes_to_upsert: &[AstNode],
    default_mode: &str,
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
            if let Some(ref mode) = patch.mode {
                fm.mode = mode.clone();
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

        let (orig_yaml, _, body) = split_frontmatter(raw)?;
        let header_block = if fm_dirty {
            fm.to_deterministic_yaml_block()
        } else {
            format!("---\n{orig_yaml}\n---")
        };

        let mut body_lines: Vec<String> = body.lines().map(|l| l.to_string()).collect();
        let mut remaining_new_nodes: Vec<&AstNode> = Vec::new();

        // First update any nodes whose #id already exists in the document
        for node in nodes_to_upsert {
            let target_id = normalize_node_id(&node.id);
            if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, &target_id) {
                let mut merged_node = node.clone();
                if merged_node.sources.is_empty() {
                    if let Ok(Some(existing_node)) =
                        parse_node_block(&body_lines[start_idx..end_idx])
                    {
                        merged_node.sources = existing_node.sources;
                    }
                }
                let replacement = merged_node.to_markdown_lines();
                body_lines.splice(start_idx..end_idx, replacement);
            } else {
                remaining_new_nodes.push(node);
            }
        }

        // Next insert remaining new nodes under `normalized_section` (or at the end of the file)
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

        let mut out = format!("{header_block}\n{}", body_lines.join("\n"));
        if !out.ends_with('\n') {
            out.push('\n');
        }
        Ok(out)
    } else {
        // Creating a brand new case markdown file
        let title = meta_patch
            .and_then(|p| p.title.clone())
            .unwrap_or_else(|| case_id.to_string());
        let mode = meta_patch
            .and_then(|p| p.mode.clone())
            .unwrap_or_else(|| default_mode.to_string());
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
            mode,
            track,
            tags,
            status,
            summary,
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

/// Losslessly weaves non-destructive invalidation `(falsified @date)`, optional `! falsifies` edge,
/// and downstream `(stale)` status modifiers into an existing case Markdown document.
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

    // 1. Update target_node_id to falsified @invalidated_at
    if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, &norm_target) {
        if let Some(mut node) = parse_node_block(&body_lines[start_idx..end_idx])? {
            node.status = NodeStatus::Falsified;
            node.invalidated_at = Some(invalidated_at.trim().trim_start_matches('@').to_string());
            node.revalidated_at = None;
            let replaced = node.to_markdown_lines();
            body_lines.splice(start_idx..end_idx, replaced);
        }
    }

    // 2. If falsified_by_node_id is in this document, ensure it has `  - ! falsifies: #target`
    if let Some(by_raw) = falsified_by_node_id {
        let norm_by = normalize_node_id(by_raw);
        if !norm_by.is_empty() {
            if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, &norm_by) {
                if let Some(mut by_node) = parse_node_block(&body_lines[start_idx..end_idx])? {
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

    // 3. Mark any downstream stale nodes present in this document as `(stale)`
    for stale_id in &norm_stale {
        if stale_id == &norm_target {
            continue;
        }
        if let Some((start_idx, end_idx)) = find_node_line_span(&body_lines, stale_id) {
            if let Some(mut stale_node) = parse_node_block(&body_lines[start_idx..end_idx])? {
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

/// Losslessly weaves `(revalidated @date)` onto `target_node_id` (clearing `(stale)`)
/// and clears `(stale)` on any `cleared_downstream_ids` that are no longer stale after revalidation.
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
        if let Some(mut node) = parse_node_block(&body_lines[start_idx..end_idx])? {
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
            if let Some(mut child_node) = parse_node_block(&body_lines[start_idx..end_idx])? {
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

fn parse_node_block(block_lines: &[String]) -> Result<Option<AstNode>> {
    if block_lines.is_empty() {
        return Ok(None);
    }
    let mut node = match parse_node_declaration_line(block_lines[0].trim_end(), None, 1)? {
        Some(n) => n,
        None => return Ok(None),
    };
    for line in &block_lines[1..] {
        let trimmed = line.trim_end();
        if trimmed.starts_with("  - ") || trimmed.starts_with("\t- ") {
            let trimmed_start = trimmed.trim_start();
            if let Some(eg) = parse_inline_edge_line(trimmed_start)? {
                node.edge_groups.push(eg);
            } else if let Some(source_ref) = parse_inline_source_line(trimmed_start) {
                node.sources.push(source_ref);
            }
        }
    }
    Ok(Some(node))
}

fn find_node_line_span(lines: &[String], target_id: &str) -> Option<(usize, usize)> {
    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim_end();
        if trimmed.starts_with("- [") {
            if let Ok(Some(node)) = parse_node_declaration_line(trimmed, None, idx + 1) {
                if node.id == target_id {
                    let mut end_idx = idx + 1;
                    while end_idx < lines.len() {
                        let next_line = lines[end_idx].trim_end();
                        if next_line.starts_with("  - ") || next_line.starts_with("\t- ") {
                            end_idx += 1;
                        } else {
                            break;
                        }
                    }
                    return Some((idx, end_idx));
                }
            }
        }
    }
    None
}

fn find_section_insert_index(lines: &[String], section_title: &str) -> Option<usize> {
    let mut in_target_section = false;
    let mut last_non_empty_in_section = 0;

    for (idx, line) in lines.iter().enumerate() {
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
        let raw = "---\ncase_id: \"c-1\"\ntitle: \"Case 1\"\nmode: \"decision_os\"\ntrack: \"main\"\ntags: []\nstatus: \"active\"\nsummary: \"\"\n---\n\n## 2026-04-12 阶段复盘\n- [fact] #f-101 @SearchService 未显式写日期的节点自动继承章节日期\n- [decision] #d-201 @2026-04-15 @SearchService 显式写了日期的节点优先使用行内日期\n## 未归档思考\n- [idea] #i-301 无日期章节下的节点保持未标注时间\n";
        let parsed = parse_case_markdown(raw).unwrap();
        assert_eq!(parsed.nodes.len(), 3);

        // Node 0: no inline @date -> raw `event_time` is None, `effective_event_time()` inherits `2026-04-12`
        assert_eq!(parsed.nodes[0].event_time, None);
        assert_eq!(
            parsed.nodes[0].effective_event_time(),
            Some("2026-04-12".to_string())
        );
        assert_eq!(
            parsed.nodes[0].to_markdown_lines(),
            vec!["- [fact] #f-101 @SearchService 未显式写日期的节点自动继承章节日期".to_string()]
        );

        // Node 1: explicit @2026-04-15 overrides section heading `2026-04-12`
        assert_eq!(
            parsed.nodes[1].effective_event_time(),
            Some("2026-04-15".to_string())
        );

        // Node 2: undated section and no inline @date -> stays None
        assert_eq!(parsed.nodes[2].effective_event_time(), None);
    }
}
