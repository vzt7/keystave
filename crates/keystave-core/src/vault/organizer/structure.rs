//! One CommonMark pass maps visible prose and inherited titles back to the
//! original physical rows used by every citation. Never rewrite source text.
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
use std::collections::HashMap;

use super::{
    assertions::{is_correction, report_marker, split_caption},
    evidence::passage_line,
    occurrences::Scope,
};

pub(super) struct Structure {
    pub(super) prose: Vec<String>,
    pub(super) sections: Vec<Option<blake3::Hash>>,
    // For V1, distinguish a signed heading from extra context contributed
    // by previous prose. A neutral outer heading can wrap a signed report.
    pub(super) inherited: Vec<bool>,
    pub(super) named_sections: HashMap<blake3::Hash, blake3::Hash>,
    pub(super) restricted: Vec<bool>,
    pub(super) corrections: Vec<bool>,
    pub(super) quoted: Vec<bool>,
    pub(super) continues: Vec<bool>,
    pub(super) scopes: Vec<Scope>,
}

// Reduce each title once, even in a long report with deeply nested headings.
struct Title {
    section: blake3::Hash,
    named: Option<blake3::Hash>,
    restricted: bool,
    correction: bool,
    scope: Scope,
}

impl Title {
    fn new(parent: Option<&Self>, text: &str, mut scope: Scope) -> Self {
        let leaf = blake3::hash(passage_line(text, true).as_bytes());
        let combine = |outer: blake3::Hash| {
            blake3::Hasher::new()
                .update(outer.as_bytes())
                .update(leaf.as_bytes())
                .finalize()
        };
        let label = text.trim_start_matches('#').trim();
        let restricted = report_marker(text) || parent.is_some_and(|t| t.restricted);
        let correction = is_correction(label) || parent.is_some_and(|t| t.correction);
        if let Some(parent) = parent {
            scope.include(parent.scope);
        }
        let section = parent.map_or(leaf, |p| combine(p.section));
        let named = parent
            .and_then(|t| t.named)
            .map(combine)
            .or_else(|| (scope.is_qualified() || restricted || correction).then_some(leaf));
        Self {
            named,
            restricted,
            correction,
            section,
            scope,
        }
    }
}

enum Block {
    Quote,
    Item,
    Heading(usize),
}

impl Structure {
    pub(super) fn for_path(lines: &[&str], path: &str) -> Self {
        if path
            .rsplit_once('.')
            .is_some_and(|(_, e)| e.eq_ignore_ascii_case("txt"))
        {
            Self::new_plain(lines)
        } else {
            Self::new(lines)
        }
    }

    fn empty(n: usize) -> Self {
        Self {
            prose: vec![String::new(); n],
            sections: vec![None; n],
            inherited: vec![false; n],
            named_sections: HashMap::new(),
            restricted: vec![false; n],
            corrections: vec![false; n],
            quoted: vec![false; n],
            continues: vec![false; n],
            scopes: vec![Scope::default(); n],
        }
    }

    pub(super) fn new_plain(lines: &[&str]) -> Self {
        let mut result = Self::empty(lines.len());
        for (i, line) in lines.iter().enumerate() {
            result.prose[i].push_str(line);
            result.continues[i] =
                i > 0 && !lines[i - 1].trim().is_empty() && !line.trim().is_empty();
        }
        result.resolve(lines, Vec::new());
        result
    }

    pub(super) fn new(lines: &[&str]) -> Self {
        let mut result = Self::empty(lines.len());
        let mut starts = Vec::with_capacity(lines.len());
        let mut source = String::new();
        for line in lines {
            starts.push(source.len());
            source.push_str(line);
            source.push('\n');
        }
        let mut blocks = Vec::new();
        let mut skip = 0;
        let mut prose = vec![false; lines.len()];
        let mut row = 0;
        for (event, span) in
            Parser::new_ext(&source, Options::ENABLE_STRIKETHROUGH).into_offset_iter()
        {
            let rows = || {
                starts.partition_point(|&p| p <= span.start) - 1
                    ..starts.partition_point(|&p| p < span.end)
            };
            let code = matches!(event, Event::Code(_));
            match event {
                Event::Start(Tag::CodeBlock(_) | Tag::HtmlBlock | Tag::Strikethrough) => skip += 1,
                Event::End(TagEnd::CodeBlock | TagEnd::HtmlBlock | TagEnd::Strikethrough) => {
                    skip -= 1
                }
                _ if skip != 0 => (),
                Event::Start(Tag::BlockQuote(_)) => {
                    let range = rows();
                    if !result.quoted[range.start] {
                        result.quoted[range.clone()].fill(true);
                    }
                    blocks.push((range, Block::Quote));
                }
                Event::Start(Tag::Item) => blocks.push((rows(), Block::Item)),
                Event::Start(Tag::Heading { level, .. }) => {
                    blocks.push((rows(), Block::Heading(level as usize)));
                }
                Event::Text(text) | Event::Code(text) => {
                    // Leaf text offsets are ordered, including nested inline markup.
                    while row + 1 < lines.len() && starts[row + 1] <= span.start {
                        row += 1;
                    }
                    // Inline identifiers can name an argument. A complete
                    // statement inside code is an example, even in a list.
                    if code && super::assertions::is_statement(&text) {
                        continue;
                    }
                    prose[row] |= !code && !text.trim().is_empty();
                    result.prose[row].push_str(&text);
                }
                Event::SoftBreak | Event::HardBreak if row + 1 < lines.len() => {
                    result.continues[row + 1] = true;
                }
                _ => (),
            }
        }
        for (text, visible) in result.prose.iter_mut().zip(prose) {
            if !visible {
                text.clear();
            }
        }
        result.resolve(lines, blocks);
        result
    }

    fn resolve(&mut self, lines: &[&str], blocks: Vec<(std::ops::Range<usize>, Block)>) {
        let mut blocks = blocks.into_iter().peekable();
        // A quote or list item inherits the surrounding title. Its own titles
        // are local to the container, including nested and adjacent lists.
        let mut containers = Vec::new();
        let mut titles: Vec<(usize, Title)> = Vec::new();
        let mut caption: Option<Title> = None;
        let mut report = false;
        let mut i = 0;
        'row: while i < lines.len() {
            while let Some(&(end, floor)) = containers.last() {
                if i < end {
                    break;
                }
                containers.pop();
                titles.truncate(floor);
                caption = None;
            }
            let mut item_end = None;
            while let Some((rows, block)) = blocks.next_if(|(rows, _)| rows.start == i) {
                if let Block::Heading(level) = block {
                    let floor = containers.last().map_or(0, |&(_, base)| base);
                    titles.truncate(floor + titles[floor..].partition_point(|(l, _)| *l < level));
                    let parent = titles.last().map(|(_, t)| t);
                    let text = self.prose[rows.clone()].join(" ");
                    let scope = Scope::event(&text);
                    let label = format!("{} {}", "#".repeat(level), text.trim());
                    let mut title = Title::new(parent, &label, scope);
                    // A quote can explicitly introduce a different report. It
                    // still inherits the enclosing withdrawal or correction.
                    if self.quoted[i]
                        && floor == titles.len()
                        && scope.numbered()
                        && scope.conflicts(parent.map_or(Scope::default(), |p| p.scope))
                    {
                        title.scope = scope;
                    }
                    self.scopes[rows.clone()].fill(title.scope);
                    self.sections[rows.clone()].fill(parent.map(|t| t.section));
                    i = rows.end;
                    self.prose[rows].fill(String::new());
                    if let Some(key) = title.named.filter(|&v| v != title.section) {
                        self.named_sections.insert(title.section, key);
                    }
                    titles.push((level, title));
                    caption = None;
                    continue 'row;
                }
                if matches!(block, Block::Item) {
                    item_end = Some(rows.end);
                }
                containers.push((rows.end, titles.len()));
            }
            let text = self.prose[i].trim();
            if !text.is_empty() {
                let parent = titles.last().map(|(_, t)| t);
                let prior = caption.take();
                let mut scope = Scope::event(text);
                let label =
                    if scope.numbered() && lines.get(i + 1).is_some_and(|s| s.trim().is_empty()) {
                        text.trim_end_matches([':', '：', '。', '.'])
                    } else {
                        text.trim_end_matches([':', '：'])
                    };
                // A disposition is part of the report context even when
                // written as a sentence. Include it in historical checks too.
                let restricted = report_marker(text);
                let marker = restricted || is_correction(label);
                let mut is_caption = restricted
                    || label
                        .chars()
                        .all(|c| c.is_alphanumeric() || c.is_whitespace());
                if self.continues.get(i + 1) == Some(&true)
                    && !marker
                    && !scope.numbered()
                    && !scope.standalone_site()
                    && !text.ends_with(['。', '！', '？', '.', '!', '?', '：', ':', '；', ';'])
                {
                    // A physical wrap can split a report identifier or an
                    // assertion. A bare title cannot split a directed claim.
                    let joined = format!("{text}{}", self.prose[i + 1].trim());
                    if !is_caption
                        || super::assertions::is_statement(text)
                        || super::assertions::is_statement(&joined)
                    {
                        scope = Scope::event(&joined);
                        is_caption = false;
                    }
                }
                let (label, body) = split_caption(text);
                let starts_report =
                    scope.numbered() && !label.is_empty() && !body.trim().is_empty();
                if starts_report && self.continues[i] && (report || !self.scopes[i - 1].numbered())
                {
                    self.continues[i] = false;
                }
                report = starts_report || report && self.continues[i];
                if let Some(title) = prior.as_ref().or(parent) {
                    self.restricted[i] = title.restricted;
                    self.corrections[i] = title.correction;
                    self.sections[i] = Some(title.section);
                    scope.include(title.scope);
                }
                // Within a paragraph, a device qualifier does not erase
                // the incident number or site supplied on a previous row.
                if !is_caption && self.continues[i] {
                    let signed = scope;
                    scope.include(self.scopes[i - 1]);
                    self.inherited[i] = scope != signed;
                    self.restricted[i] |= self.restricted[i - 1];
                    self.corrections[i] |= self.corrections[i - 1];
                }
                self.scopes[i] = scope;
                if let Some(end) = item_end {
                    // A Markdown child block identifies its parent even if
                    // that item is a full sentence rather than a caption.
                    if blocks.peek().is_some_and(|(next, _)| next.start < end) {
                        titles.push((0, Title::new(prior.as_ref().or(parent), text, scope)));
                    }
                } else if is_caption && (!self.continues[i] || scope.is_qualified() || marker) {
                    // A neutral interjection within the current paragraph
                    // cannot split a direct denial from its subject.
                    caption = Some(Title::new(parent, text, scope));
                }
            } else if !lines[i].trim().is_empty() {
                caption = None;
            }
            i += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_identity_uses_whole_identifiers_and_the_relevant_statement() {
        let same = |a: &str, b: &str| Scope::event(a).same_incident(Scope::event(b));
        for (a, b) in [
            ("上海A厂事故125", "上海 A厂事故125"),
            ("事故125", "据现场记录，事故125"),
            ("补充说明，事故125", "事故125"),
            ("上海仓库，事故125", "上海仓库事故125"),
            (
                "事故125：电压下降导致停机。",
                "事故125：电压下降导致停机。 已将设备送回厂家。",
            ),
        ] {
            assert!(same(a, b), "{a} / {b}");
        }
        for (a, b) in [
            ("事故编号 20261229000000001", "事故编号 20261229000000002"),
            ("上海甲厂事故125", "杭州甲厂事故125"),
            ("事故125（上海分店）", "事故125（杭州分店）"),
            ("地点：上海，事故125", "地点：杭州，事故125"),
        ] {
            assert!(Scope::event(a).conflicts(Scope::event(b)), "{a} / {b}");
        }
    }

    #[test]
    fn inline_identifiers_are_prose_but_code_samples_are_not_assertions() {
        let md = Structure::new(&[
            "- `更正：水压下降与停机保护无关。`",
            "1. `更正：水压下降与停机保护无关。`",
            "**`更正：水压下降与停机保护无关。`**",
            "- `甲厂事故125`",
            "- `水压下降`与`停机保护`无关。",
        ]);
        assert!(md.prose[..4].iter().all(String::is_empty));
        assert_eq!(md.prose[4], "水压下降与停机保护无关。");
    }

    #[test]
    fn nested_reports_inherit_only_their_own_containers() {
        let md = Structure::new(&[
            "## 已作废",
            "> 甲厂事故125",
            "> 只读记录。",
            "",
            "## 更正",
            "- 乙厂事故310，现场确认。",
            "  - 2号设备。",
            "- 丙厂事故420",
            "  - 3号设备。",
            "## 现状",
            "普通记录。",
        ]);
        assert!(md.restricted[2] && !md.restricted[6]);
        assert!(md.corrections[6] && md.corrections[8] && !md.corrections[10]);
        assert_eq!(md.scopes[6], Scope::parse("乙厂事故310，2号设备"));
        assert_eq!(md.scopes[8], Scope::parse("丙厂事故420，3号设备"));
        assert!(!md.scopes[10].is_qualified());
    }

    #[test]
    fn markup_changes_neither_source_rows_nor_neighboring_reports() {
        let lines = [
            "## 甲厂事故125",
            "> ## 乙厂事故310",
            "> **阀门堵塞**导致水压下降。",
            "",
            "- 1 号泵",
            "- 2 号泵",
            "  水压下降。",
        ];
        let md = Structure::new(&lines);
        assert_eq!(md.prose[2], "阀门堵塞导致水压下降。");
        assert!(md.quoted[2] && !md.quoted[4]);
        assert_eq!(md.scopes[2], Scope::parse("乙厂事故310"));
        assert_eq!(md.scopes[4], Scope::parse("甲厂事故125，1号泵"));
        assert_eq!(md.scopes[5], Scope::parse("甲厂事故125，2号泵"));
        assert_eq!(md.scopes[6], md.scopes[5]);

        let text = Structure::new_plain(&lines);
        assert_eq!(text.prose, lines);
        assert!(!text.quoted[2]);
        assert!(text.sections.iter().all(Option::is_none));
    }
}
