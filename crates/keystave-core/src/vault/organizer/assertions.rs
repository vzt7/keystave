//! Conservative, directed matches of explicit source clauses. Shared by
//! the live projection and extraction. No matching based on word proximity.
use super::{occurrences::Scope, CorrectionDecision, SourceLines};
use std::collections::{BTreeSet, HashMap};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Default)]
pub(in crate::vault) struct Assertions {
    sentences: Vec<Sentence>,
    rows: Vec<Row>,
    by_term: HashMap<(char, char), Vec<usize>>,
    disputes: HashMap<(char, char), Vec<usize>>,
    abbreviations: HashMap<(char, char), Vec<usize>>,
}

#[derive(Default)]
struct Row {
    context: (Scope, Option<blake3::Hash>),
    facts: Vec<String>,
    end: usize,
    visible: Option<blake3::Hash>,
}

struct Sentence {
    correction: bool,
    restricted: bool,
    line: usize,
    text: String,
    clauses: Vec<Clause>,
}

struct Clause {
    cause: String,
    effect: String,
    denial: bool,
    symmetric: bool,
    exclusive: bool,
}

fn plain(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub(super) const PREDICATES: [&str; 5] = ["导致", "触发", "引起", "caused", "cause"];

impl Clause {
    fn parse(text: &str, previous: &str, correcting: bool) -> Option<Self> {
        // Exclusive assignments dispute other predecessors of the named
        // result. Do not require the replaced predecessor to be repeated.
        let assignment = text
            .split_once("唯一")
            .and_then(|(e, r)| {
                let (noun, c) = r.split_once(['是', '为'])?;
                let e = if e.is_empty() {
                    previous.split_once(['由', '系'])?.0
                } else {
                    e
                };
                matches!(noun, "原因" | "触发源" | "触发条件").then_some((e, c))
            })
            .or_else(|| {
                let body =
                    correcting.then_some(text.rsplit_once(['：', ':']).map_or(text, |p| p.1))?;
                body.split_once('由').or_else(|| {
                    body.split_once('系')
                        .filter(|(head, _)| !head.ends_with('关'))
                })
            });
        if let Some((effect, cause)) =
            assignment.filter(|(e, c)| !e.is_empty() && !c.is_empty() && !e.ends_with(['非', '是']))
        {
            return Some(Self {
                cause: cause.into(),
                effect: effect.trim_end_matches(['的', '改']).into(),
                denial: true,
                symmetric: false,
                exclusive: true,
            });
        }
        let (left, right, denial, symmetric) = if let Some((a, b)) = text
            .strip_suffix("无关")
            .or_else(|| text.strip_suffix("没有因果关系"))
            .or_else(|| {
                text.strip_suffix("因果关系不成立")
                    .map(|s| s.trim_end_matches('的'))
            })
            .and_then(|s| s.rsplit_once(['与', '和', '跟']))
            .or_else(|| text.split_once("unrelatedto"))
        {
            (
                if a.is_empty() {
                    previous.rsplit_once("导致").map_or(previous, |p| p.1)
                } else {
                    a
                },
                b,
                true,
                true,
            )
        } else if let Some((effect, rest)) = ["并非由", "不是由", "notcausedby"]
            .iter()
            .find_map(|p| text.split_once(p))
        {
            // In a passive denial the same predicate follows the cause.
            // Strip only a complete predicate, never part of the argument.
            let body = rest.strip_suffix('的').unwrap_or(rest);
            let cause = PREDICATES
                .into_iter()
                .filter(|p| !p.is_ascii())
                .chain(["所致"])
                .find_map(|p| body.strip_suffix(p))
                .unwrap_or(rest);
            (cause, effect, true, false)
        } else if let Some((effect, cause)) = text
            .strip_suffix("所致")
            .and_then(|s| s.rsplit_once("并非"))
        {
            (cause, effect, true, false)
        } else if let Some((a, b)) = text
            .strip_suffix("的原因")
            .and_then(|s| s.split_once("并非"))
        {
            (a, b, true, false)
        } else {
            let (a, b) = PREDICATES.iter().find_map(|p| text.split_once(p))?;
            // Negation belongs to the predicate, including its modifiers.
            static NEGATION: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
                regex::Regex::new(r"(?:(?:实际上?)?(?:从来|从|并)?(?:不(?:可能|能|会|再|应)?|未|没有)(?:直接)?|didnot)$")
                    .unwrap()
            });
            // A verdict can also take the whole quoted assertion as subject.
            static VERDICT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
                regex::Regex::new(r#"(?:[”」’"](?:这[一条]?|的)?|这[一条]?|的)(?:说法|结论|表述|判断)?(?:已被|被|已)?(?:证伪|撤回|作废|不成立|不属实|有误|是错误的)$"#).unwrap()
            });
            let negative = NEGATION.find(a);
            let verdict = VERDICT.find(b);
            (
                negative.map_or(a, |m| &a[..m.start()]),
                verdict.map_or(b, |m| &b[..m.start()]),
                negative.is_some() || verdict.is_some(),
                false,
            )
        };
        // Preserve the assertion's status before removing the speaker or
        // subject prefix. A retracted quotation is not fresh support.
        let (_, argument) = left.rsplit_once(['：', ':']).unwrap_or(("", left));
        let denial = denial
            || ["并非", "不是", "不再是"]
                .iter()
                .any(|p| argument.starts_with(p));
        let cause = argument.trim_start_matches('“').to_owned();
        if cause.is_empty() || right.is_empty() {
            return None;
        }
        Some(Self {
            cause,
            effect: right.to_owned(),
            denial,
            symmetric,
            exclusive: false,
        })
    }

    fn subject(&self) -> &str {
        self.effect
            .rsplit(['：', ':'])
            .next()
            .unwrap_or_default()
            .trim_start_matches("本次")
    }

    fn matches(&self, cause: &str, effect: &str, text: &str) -> bool {
        // Restrict short names to complete arguments. “A 的时间与 B 的时间无关”
        // does not retract A -> B. A shared device can be named just once.
        let names = |arg: &str, event: &str| {
            let subject = arg.split_once('是').map_or(arg, |(s, _)| s);
            let name = subject
                .trim_end_matches('而')
                .trim_end_matches("确实")
                .trim_end_matches("也会")
                .trim_end_matches("触发")
                .trim_end_matches("was")
                .trim_start_matches('了');
            !name.is_empty()
                && (name.ends_with(event)
                    || (event.is_ascii() && event.len() >= 3 && name.starts_with(event))
                    || (name.chars().count() >= 2
                        && event.starts_with(name)
                        && text.contains(event)))
        };
        if self.exclusive {
            let subject = self.subject();
            return !self.cause.contains(cause)
                && (names(subject, effect)
                    || subject.chars().count() >= 2 && effect.starts_with(subject));
        }
        (names(&self.cause, cause) && names(&self.effect, effect))
            || (self.symmetric && names(&self.cause, effect) && names(&self.effect, cause))
    }
}

// A label on one endpoint cannot supply the prefix of a site or
// identifier on the other endpoint.
fn subject_scope(cause: &str, effect: &str) -> Scope {
    let mut scope = Scope::parse(cause);
    scope.include(Scope::parse(effect));
    scope
}

fn events(cause: &str, effect: &str) -> (String, String) {
    let (c, e) = (plain(cause), plain(effect));
    let common = c
        .chars()
        .zip(e.chars())
        .take_while(|(a, b)| a == b)
        .map(|(ch, _)| ch.len_utf8())
        .sum::<usize>();
    let event = |s: &str| {
        let s = if s[common..].chars().count() >= 2 {
            &s[common..]
        } else {
            s
        };
        s.trim_start_matches("触发")
            .trim_end_matches("触发")
            .to_owned()
    };
    let c = event(&c);
    let e = event(&e);
    // A result may include the subject in its label ("stop triggered alarm").
    let result = e
        .strip_prefix(&c)
        .and_then(|tail| tail.strip_prefix("触发"))
        .unwrap_or(&e);
    (c, result.to_owned())
}

pub(super) fn is_statement(text: &str) -> bool {
    plain(text)
        .split(['，', ',', '。', '.', '！', '!', '？', '?', '；', ';'])
        .any(|part| Clause::parse(part, "", true).is_some())
}

pub(super) fn is_correction(label: &str) -> bool {
    label.contains("更正") || label.contains("修正") || label.contains("勘误")
}

// A disposition qualifies a claim or a report, not every noun in
// a heading. Match it at a grammatical boundary ("错误记录" vs "错误码").
pub(super) fn qualified(label: &str) -> bool {
    static STATUS: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(concat!(
            r"(?:^|[：:，,（(]|已被?|被|前文|结论|说法|记录)(?:否定|失效|撤[回销]|作废|推翻|否认|误传|误报|非真实|不成立|不属实|错误|演练|假设|假如|如果|推测|疑似|待(?:确认|核实|复核)|未经?证实)[）)]?$",
            r"|(?:作废|撤回|假设|错误|演练|误报|非真实|失效)的?旧?(?:说法|结论|记录|报告|情况|示例|场景|案例)(?:如下)?$",
            r"|(?:假设|演练|误传)$",
        )).unwrap()
    });
    STATUS.is_match(label.trim())
}

// An inline caption may move into a heading. Its incident and stance
// are checked separately from the visible observation.
pub(super) fn fact_text(text: &str) -> &str {
    if let Some((label, body)) = text.split_once(['：', ':']) {
        if !body.trim().is_empty()
            && !qualified(label)
            && !is_correction(label)
            && label
                .chars()
                .all(|c| c.is_alphanumeric() || c.is_whitespace())
            && !label.ends_with(|c: char| c.is_ascii_digit())
        {
            return body.trim_start();
        }
    }
    text.strip_prefix("记录 ").unwrap_or(text)
}

impl Assertions {
    #[cfg(test)]
    fn index(lines: &[&str]) -> Self {
        Self::new(&SourceLines::for_path(lines, "test.md"))
    }

    pub(super) fn new(source: &SourceLines) -> Self {
        let structure = &source.structure;
        let mut out = Self {
            rows: structure
                .scopes
                .iter()
                .copied()
                .zip(structure.sections.iter().copied())
                .map(|context| Row {
                    context,
                    ..Row::default()
                })
                .collect(),
            ..Self::default()
        };
        // A reversed assertion corrects the original direction. Index
        // earlier statements once, only for notes containing corrections.
        let mut directions = structure
            .prose
            .iter()
            .any(|t| is_correction(t))
            .then(BTreeSet::new);
        let mut paragraph = false;
        let mut next = 0;
        while next < structure.prose.len() {
            let i = next;
            next += 1;
            // A soft line break may wrap a sentence. Keep physical lines
            // for navigation and index the observation only once.
            let mut line = std::borrow::Cow::Borrowed(structure.prose[i].trim());
            while next < structure.prose.len()
                && structure.continues[next]
                && !line.is_empty()
                && !structure.prose[next].is_empty()
                && !line.ends_with(['。', '！', '？', '.', '!', '?', '：', ':', '；', ';'])
                && structure.quoted[next] == structure.quoted[i]
                && structure.sections[next] == structure.sections[i]
                && !structure.scopes[next].conflicts(structure.scopes[i])
            {
                line.to_mut().push_str(structure.prose[next].trim());
                next += 1;
            }
            // A citation can start on a continuation row (e.g. after a
            // one-line report label). Keep its physical text addressable.
            for j in i + 1..next {
                let text = fact_text(structure.prose[j].trim());
                out.rows[j].visible = Some(blake3::hash(
                    super::evidence::passage_line(text, true).as_bytes(),
                ));
                out.rows[j]
                    .facts
                    .push(plain(text.trim_end_matches(['。', '！', '.', '!'])));
            }
            let row = &mut out.rows[i];
            row.end = next;
            if !line.is_empty() {
                row.visible = Some(blake3::hash(
                    super::evidence::passage_line(fact_text(&line), true).as_bytes(),
                ));
            }
            // A report label can qualify a whole paragraph, including
            // subsequent lines witnessing the same incident.
            paragraph &= structure.continues[i];

            for raw in line
                .split_sentence_bounds()
                .flat_map(|s| s.split(['；', ';']))
            {
                let raw = raw.trim();
                let label = raw.rsplit_once(['：', ':']).map_or("", |p| p.0);
                let correction = structure.corrections[i]
                    || is_correction(label)
                    || raw
                        .split_once(['，', ','])
                        .is_some_and(|p| is_correction(p.0));
                let labeled = qualified(label);
                let retracted = structure.restricted[i]
                    || paragraph
                    || raw.ends_with(['?', '？'])
                    || labeled
                    || ["假如", "假设", "如果"].iter().any(|s| raw.starts_with(s));
                let raw = raw.trim_end_matches(['。', '！', '.', '!', '?', '？']);
                if raw.is_empty() {
                    continue;
                }
                let text = plain(raw);
                let fact = if retracted {
                    format!("?{text}")
                } else {
                    plain(fact_text(raw))
                };
                out.rows[i].facts.push(fact);
                // An explicit subject qualifies every coordinated clause.
                // Index the shared sentence once, including abbreviated names.
                let mut previous = "";
                let mut clauses: Vec<Clause> = Vec::new();
                for part in text.split(['，', ',']) {
                    if let Some(mut clause) =
                        Clause::parse(part, previous, correction || label.contains("复核"))
                    {
                        clause.denial |= retracted;
                        if !clause.denial {
                            if let Some(seen) = &mut directions {
                                seen.insert((
                                    structure.scopes[i],
                                    clause.cause.clone(),
                                    clause.effect.clone(),
                                ));
                            }
                        }
                        if !clause.denial && correction {
                            // A corrected assignment disputes a different cause
                            // of this result. An additional cause can coexist.
                            // A reversal targets the opposite directed edge only.
                            if clauses.is_empty()
                                && !directions.as_ref().is_some_and(|seen| {
                                    seen.contains(&(
                                        structure.scopes[i],
                                        clause.effect.clone(),
                                        clause.cause.clone(),
                                    ))
                                })
                                && !clause
                                    .cause
                                    .trim_end_matches(['会', '可'])
                                    .ends_with(['也', '还', '亦'])
                            {
                                clauses.push(Clause {
                                    cause: clause.cause.clone(),
                                    effect: clause.effect.trim_start_matches('了').to_owned(),
                                    denial: true,
                                    symmetric: false,
                                    exclusive: true,
                                });
                            }
                            clauses.push(Clause {
                                cause: clause.effect.clone(),
                                effect: clause.cause.clone(),
                                denial: true,
                                symmetric: false,
                                exclusive: false,
                            });
                        }
                        clauses.push(clause);
                    }
                    previous = part;
                }
                // A caption can be a complete sentence of its own. Apply
                // its stance before considering the next statement.
                if out.rows[i].facts.len() == 1 {
                    paragraph |= labeled || clauses.is_empty() && qualified(raw);
                }
                if clauses.is_empty() {
                    continue;
                }
                for clause in clauses.iter().filter(|c| c.exclusive) {
                    let mut chars = clause.subject().chars();
                    if let (Some(a), Some(b)) = (chars.next(), chars.next()) {
                        out.abbreviations
                            .entry((a, b))
                            .or_default()
                            .push(out.sentences.len());
                    }
                }
                for (denial, index) in [(false, &mut out.by_term), (true, &mut out.disputes)] {
                    if !clauses.iter().any(|c| c.denial == denial) {
                        continue;
                    }
                    for term in text.chars().zip(text.chars().skip(1)) {
                        let ids = index.entry(term).or_default();
                        if ids.last() != Some(&out.sentences.len()) {
                            ids.push(out.sentences.len());
                        }
                    }
                }
                out.sentences.push(Sentence {
                    correction: correction
                        || text
                            .split(['，', ','])
                            .any(|part| part.starts_with("上述") || part.starts_with("以上")),
                    restricted: retracted || structure.quoted[i],
                    line: i + 1,
                    text,
                    clauses,
                });
            }
        }
        out
    }

    pub(super) fn observations(&self, line: usize) -> impl Iterator<Item = blake3::Hash> + '_ {
        self.rows[line - 1]
            .facts
            .iter()
            .map(|fact| blake3::hash(fact.as_bytes()))
    }

    pub(super) fn visible(&self, line: usize) -> Option<blake3::Hash> {
        self.rows.get(line - 1)?.visible
    }

    pub(super) fn end(&self, last: usize) -> usize {
        self.rows[last - 1].end.max(last)
    }

    // Keep the actual observation on each end of a handoff. A separate
    // sentence about filing the report is not part of that observation.
    pub(super) fn write_facts(
        &self,
        hash: &mut blake3::Hasher,
        start: usize,
        end: usize,
        pair: (&str, &str),
        pivot: usize,
    ) -> Option<(usize, &str)> {
        let (a, b) = events(pair.0, pair.1);
        let mut landmark = None;
        let mut at = start - 1;
        while at < end {
            let line = at + 1;
            let row = &self.rows[at];
            at = row.end.max(at + 1);
            let row = &row.facts;
            let relevant = |s: &String| s.contains(&a) || s.contains(&b);
            let filter = row.len() > 1 && row.iter().any(relevant);
            for fact in row.iter().filter(|s| !filter || relevant(s)) {
                hash.update(fact.as_bytes()).update(&[0]);
                if landmark.is_none() || line == pivot {
                    landmark = Some((line, fact.as_str()));
                }
            }
        }
        landmark
    }

    pub(super) fn has_denials(&self) -> bool {
        !self.disputes.is_empty()
    }

    /// Check a provider's verdict against the cited *directed* assertion.
    /// A partial reference can open a question only about a sole known
    /// consequence. It cannot establish or retire a relationship.
    pub(super) fn correction(
        &self,
        cause: &str,
        effect: &str,
        cited: &[&str],
        start: usize,
        decision: CorrectionDecision,
        sole: bool,
    ) -> Option<CorrectionDecision> {
        use CorrectionDecision::*;
        let (c, e) = events(cause, effect);
        let raw = cited.join(" ");
        let mut scope = Scope::default();
        for row in self.rows.get(start - 1..start - 1 + cited.len())? {
            scope.include(row.context.0);
        }
        let subject = subject_scope(cause, effect);
        if c.is_empty() || e.is_empty() || scope.conflicts(subject) {
            return None;
        }
        let text = plain(&raw);
        let end = start + cited.len() - 1;
        if !text.contains(&c) || !text.contains(&e) {
            if !sole
                || decision != Withdraw
                || scope != Scope::default() && subject == Scope::default()
            {
                return None;
            }
            let first = self.sentences.partition_point(|s| s.line < start);
            let directed = self.sentences[first..]
                .iter()
                .take_while(|s| s.line <= end)
                .flat_map(|s| &s.clauses)
                .any(|a| a.denial && !a.symmetric && a.cause.ends_with(&c));
            return directed.then_some(Uncertain);
        }
        let affirmed = self.supports(cause, effect, start, end);
        let denied = self
            .scan(cause, effect, true, start..=end, start)
            .next()
            .is_some();
        match decision {
            Confirm if !affirmed => Some(Uncertain),
            Withdraw
                if !denied
                    && (affirmed
                        || self
                            .scan(effect, cause, true, start..=end, start)
                            .next()
                            .is_some()) =>
            {
                None
            }
            _ => Some(decision),
        }
    }

    fn scan<'a>(
        &'a self,
        cause: &str,
        effect: &str,
        denial: bool,
        range: std::ops::RangeInclusive<usize>,
        anchor: usize,
    ) -> impl Iterator<Item = &'a Sentence> + 'a {
        let (scope, section) = self
            .rows
            .get(anchor.wrapping_sub(1))
            .map(|r| r.context)
            .unwrap_or_default();
        let terms = if denial {
            &self.disputes
        } else {
            &self.by_term
        };
        let (c, e) = if terms.is_empty() {
            Default::default()
        } else {
            events(cause, effect)
        };
        // Every exact match contains the result. Only exclusive assignments
        // can abbreviate it or omit the former cause.
        let ids = |t| terms.get(&t).map_or(&[][..], Vec::as_slice);
        let mut pairs = e.chars().zip(e.chars().skip(1)).peekable();
        let extra = if denial { "" } else { &c };
        let abbreviated = denial
            .then(|| self.abbreviations.get(pairs.peek()?))
            .flatten();
        let exact = if c.is_empty() || e.is_empty() {
            &[][..]
        } else {
            pairs
                .chain(extra.chars().zip(extra.chars().skip(1)))
                .map(ids)
                .min_by_key(|v| v.len())
                .unwrap_or_default()
        };
        // A short exclusive assignment adds only its own postings. It
        // cannot force every ordinary dispute into a common-prefix scan.
        let within = |terms: &'a [usize]| {
            let a = terms.partition_point(|&i| self.sentences[i].line < *range.start());
            let b = terms.partition_point(|&i| self.sentences[i].line <= *range.end());
            &terms[a..b]
        };
        let exact = within(exact);
        let short = within(abbreviated.map_or(&[], Vec::as_slice));
        let mut expected = scope;
        if !exact.is_empty() || !short.is_empty() {
            expected.include(subject_scope(cause, effect));
        }
        exact
            .iter()
            .rev()
            .chain(
                short
                    .iter()
                    .rev()
                    .filter(move |id| exact.binary_search(id).is_err()),
            )
            .map(move |&id| &self.sentences[id])
            .filter(move |s| {
                let (other, heading) = self.rows[s.line - 1].context;
                if (s.restricted && anchor != s.line)
                    || (anchor > 0
                        && section != heading
                        && !s.correction
                        && !scope.same_incident(other))
                    || !s
                        .clauses
                        .iter()
                        .any(|a| a.denial == denial && a.matches(&c, &e, &s.text))
                {
                    return false;
                }
                !other.conflicts(expected)
                    && (anchor == 0 || !denial || !other.is_qualified() || expected.is_qualified())
            })
    }

    #[cfg(test)]
    fn find(&self, cause: &str, effect: &str) -> Option<(usize, &str)> {
        self.conflict(cause, effect, 0)
    }

    pub(super) fn conflicting_lines<'a>(
        &'a self,
        cause: &str,
        effect: &str,
    ) -> impl Iterator<Item = usize> + 'a {
        self.scan(cause, effect, true, 1..=usize::MAX, 0)
            .map(|s| s.line)
    }

    // The order of disputed statements cannot change a human decision.
    pub(super) fn disputes(&self, cause: &str, effect: &str, anchor: usize) -> BTreeSet<&str> {
        self.scan(cause, effect, true, 1..=usize::MAX, anchor)
            .map(|s| fact_text(&s.text))
            .collect()
    }

    pub(super) fn conflict(
        &self,
        cause: &str,
        effect: &str,
        anchor: usize,
    ) -> Option<(usize, &str)> {
        self.scan(cause, effect, true, 1..=usize::MAX, anchor)
            .next()
            .map(|s| (s.line, fact_text(&s.text)))
    }

    pub(super) fn supports(&self, cause: &str, effect: &str, start: usize, end: usize) -> bool {
        self.scan(cause, effect, false, start..=end, start)
            .next()
            .is_some()
            && self.conflict(cause, effect, start).is_none()
    }

    #[cfg(test)]
    fn positive(&self, cause: &str, effect: &str) -> bool {
        self.supports(cause, effect, 1, usize::MAX)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_verdict_cannot_reverse_the_cited_statement() {
        use CorrectionDecision::*;
        let check = |text, decision, sole| {
            let lines = [text];
            Assertions::index(&lines).correction("水压下降", "停机保护", &lines, 1, decision, sole)
        };
        let partial = "水压下降并非报告所述后果的原因。";
        assert_eq!(check(partial, Withdraw, true), Some(Uncertain));
        assert_eq!(check(partial, Withdraw, false), None);
        assert_eq!(check("水压下降导致停机保护。", Withdraw, true), None);
        assert_eq!(check("停机保护未导致水压下降。", Withdraw, true), None);
        assert_eq!(
            check("水压下降与停机保护无关。", Confirm, true),
            Some(Uncertain)
        );
    }
    #[test]
    fn a_paragraph_label_reaches_the_continuation_but_not_the_next_report() {
        for label in [
            "事故 125 勘误，前文作废",
            "事故 125 错误记录",
            "补录：待确认",
        ] {
            let first = format!("{label}：保险丝熔断导致PLC断电。");
            let next = "PLC断电导致声光报警。";
            let index = Assertions::index(&[&first, next, "", next]);
            assert!(!index.supports("PLC断电", "声光报警", 2, 2));
            assert!(index.supports("PLC断电", "声光报警", 4, 4));
        }
    }

    #[test]
    fn explicit_corrections_apply_to_one_directed_pair() {
        let pressure = "1 号水泵水压下降";
        let stop = "1 号水泵触发停机保护";
        let alarm = "1 号水泵停机保护触发声光报警";
        let index = Assertions::index(&[
            "1 号水泵停机保护是手动触发的，与水压下降无关。停机保护触发了声光报警。",
        ]);
        assert!(index.find(pressure, stop).is_some());
        assert!(index.find(stop, alarm).is_none());
        assert!(index.positive(stop, alarm));
        assert!(!index.positive(pressure, stop));
        let example = Assertions::index(&["水压下降导致停机保护。", "`水压下降与停机保护无关。`"]);
        assert!(example.positive("水压下降", "停机保护"));
        for caption in ["说明", "更正：", "## 更正"] {
            let denied = Assertions::index(&[
                "水压下降导致停机保护。",
                caption,
                "水压下降与停机保护没有因果关系。",
            ]);
            assert!(!denied.positive("水压下降", "停机保护"), "{caption}");
        }
        for intro in [
            "待确认。",
            "更正：原结论已撤回。",
            "经核实，以下说法不成立：",
        ] {
            let line = format!("{intro}水压下降导致停机保护。");
            assert!(
                !Assertions::index(&[&line]).positive("水压下降", "停机保护"),
                "{line}"
            );
        }
        let joined = Assertions::index(&[
            "周报补录：1 号水泵水压下降导致停机保护触发，停机保护导致声光报警。",
        ]);
        assert!(joined.positive(pressure, stop) && joined.positive(stop, alarm));
        assert!(!joined.positive("2 号水泵触发停机保护", "2 号水泵停机保护触发声光报警"));
        let reverse = Assertions::index(&["停机保护并未导致水压下降。"]);
        assert!(!reverse.positive(stop, pressure) && reverse.find(stop, pressure).is_some());
        for sentence in [
            "更正：水压下降触发停机保护的说法已被证伪。",
            "1 号水泵“水压下降导致停机保护触发”这一说法不成立。",
            "水压下降从未触发停机保护。",
        ] {
            let report = Assertions::index(&["水压下降导致停机保护。", "## 更正", sentence]);
            assert!(report.find(pressure, stop).is_some(), "{sentence}");
            assert!(!report.positive(pressure, stop));
        }
        for sentence in [
            "另案：2 号水泵水压下降与停机保护无关。",
            "1 号水泵停机保护没有导致水压下降。",
            "1 号水泵停机保护触发时间与水压下降时间无关。",
        ] {
            assert!(
                Assertions::index(&[sentence])
                    .find(pressure, stop)
                    .is_none(),
                "{sentence}"
            );
        }
        assert!(Assertions::index(&["乙厂水压下降与乙厂停机保护无关。"])
            .find("甲厂水压下降", "甲厂停机保护")
            .is_none());
        assert!(Assertions::index(&["复核发现水压下降并非停机保护的原因。"])
            .find("水压下降", "停机保护")
            .is_some());
        assert!(Assertions::index(&[
            "复查确认：1 号水泵水压下降确实导致停机保护触发，停机保护导致声光报警。"
        ])
        .positive(pressure, stop));
    }
}
