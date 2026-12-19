//! Resolve extraction input and its one-based citation from the same file contents.
use anyhow::{ensure, Context, Result};

pub(super) const NOTE_PROMPT: &str = "在此自由记录会议原话、调研摘录、脑暴草稿或 Agent 讨论纪要。";
pub(super) const EXTRACTION_HINT: &str = "核心事实与结论可在左侧文档列表悬停或右键触发「提炼为节点」，萃取为结构化卷宗节点并自动挂载 `@source` 溯源锚点。";

fn line_number(value: &str) -> Result<usize> {
    ensure!(
        !value.is_empty() && value.bytes().all(|c| c.is_ascii_digit()),
        "Invalid source line number"
    );
    value.parse().context("Invalid source line number")
}

fn line_bounds(range: &str, count: usize) -> Result<(usize, usize)> {
    let range = range.strip_prefix('#').unwrap_or(range);
    let rest = range
        .strip_prefix('L')
        .context("Expected a source range such as L2-L4")?;
    let (start, end) = match rest.split_once('-') {
        Some((a, b)) => (
            line_number(a)?,
            line_number(b.strip_prefix('L').unwrap_or(b))?,
        ),
        None => {
            let line = line_number(rest)?;
            (line, line)
        }
    };
    ensure!(
        start > 0 && start <= end && end <= count,
        "Source range {range} is outside the note ({count} lines)"
    );
    Ok((start, end))
}

fn prose(line: &str) -> Option<&str> {
    let line = line.trim();
    if line.starts_with("# ")
        || line.starts_with("##")
        || line.starts_with("> 类型：自由随写")
        || line.starts_with("> 关联卷宗：")
    {
        return None;
    }
    let text = line
        .trim_start_matches("- ")
        .trim_start_matches("* ")
        .trim();
    // A freshly created template contains instructions, but no evidence yet.
    if text == EXTRACTION_HINT
        || text.split_once(' ').is_some_and(|(date, prompt)| {
            prompt == NOTE_PROMPT
                && date.len() == 10
                && date.bytes().all(|c| c == b'-' || c.is_ascii_digit())
        })
    {
        return None;
    }
    text.chars()
        .any(|c| !c.is_whitespace() && !"-*#_>`".contains(c))
        .then_some(text)
}

pub(super) fn resolve(
    raw: &str,
    excerpt: Option<&str>,
    range: Option<&str>,
) -> Result<(String, String)> {
    let raw = raw.trim_start_matches('\u{feff}');
    let lines: Vec<_> = raw.lines().collect();
    let range = range.map(str::trim).filter(|s| !s.is_empty());
    let (start, end) = range
        .map(|r| line_bounds(r, lines.len()))
        .transpose()?
        .unwrap_or((1, lines.len()));
    let body_start = if lines.first().is_some_and(|l| l.trim() == "---") {
        lines
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, l)| matches!(l.trim(), "---" | "..."))
            .context("Source frontmatter has no closing delimiter")?
            .0
            + 2
    } else {
        1
    };
    let from = start.max(body_start);
    ensure!(from <= end, "No source body in the selected lines");
    let selected = &lines[from - 1..end];

    let (text, first, last) =
        if let Some(excerpt) = excerpt.map(str::trim).filter(|s| !s.is_empty()) {
            // A selection can start or end mid-line. Compare with normalized line
            // endings without changing the bytes on disk.
            let excerpt = excerpt.replace("\r\n", "\n");
            let body = selected.join("\n");
            let span = excerpt.lines().count();
            let (mut previous, mut index) = (0, 0);
            let first = body
                .match_indices(&excerpt)
                .find_map(|(offset, _)| {
                    index += body[previous..offset]
                        .bytes()
                        .filter(|&c| c == b'\n')
                        .count();
                    previous = offset;
                    selected[index..index + span]
                        .iter()
                        .any(|l| prose(l).is_some())
                        .then_some(from + index)
                })
                .context("The excerpt does not match the selected source text")?;
            (excerpt, first, first + span - 1)
        } else {
            let mut content = selected
                .iter()
                .enumerate()
                .filter_map(|(i, l)| prose(l).map(|s| (from + i, s)));
            let (first, text) = content
                .next()
                .context("No source body in the selected lines")?;
            match content.next() {
                Some((last, next)) => (format!("{text}；{next}"), first, last),
                None => (text.to_owned(), first, first),
            }
        };
    let (first, last) = if range.is_some() {
        (start, end)
    } else {
        (first, last)
    };
    let anchor = if first == last {
        format!("L{first}")
    } else {
        format!("L{first}-L{last}")
    };
    Ok((text, anchor))
}
