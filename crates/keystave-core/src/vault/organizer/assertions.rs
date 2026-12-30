//! Conservative, directed matches of explicit source clauses. Shared by
//! the live projection and extraction. No matching based on word proximity.
use super::{occurrences::Scope, CorrectionDecision, SourceLines};
use regex::Regex;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    sync::{LazyLock, OnceLock},
};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Default)]
pub(in crate::vault) struct Assertions {
    sentences: Vec<Sentence>,
    rows: Vec<Row>,
    by_term: HashMap<(char, char), Vec<usize>>,
    disputes: HashMap<(char, char), Vec<usize>>,
    replacements: HashSet<(char, char)>,
    by_incident: OnceLock<BTreeMap<Scope, Vec<usize>>>,
}

enum Search {
    Dispute,
    Support,
    SameIncident,
}

#[derive(Default)]
struct Row {
    context: (Scope, Option<blake3::Hash>),
    facts: Vec<Fact>,
    end: usize,
    visible: Option<blake3::Hash>,
}

// Keep one normalized string. Earlier receipts signed either the suffix
// after one caption or the suffix after all of them, even for qualifiers
// that did not contribute to the separate event index.
struct Fact {
    text: String,
    start: [usize; 3],
    qualifier_len: usize,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Captions {
    Current,
    Single,
    Bare,
}

impl Captions {
    pub(super) const LEGACY: [Self; 2] = [Self::Single, Self::Bare];

    fn parse(text: &str) -> ([&str; 3], &str) {
        let mut visible = text;
        let mut single = text;
        let mut bare = text;
        let mut qualified = false;
        let mut rest = text;
        while let Some((label, body)) = caption(rest) {
            // Remove report labels and subjects already checked in the
            // event signature. Other labels are part of the observation.
            if !qualified {
                let name = label.trim();
                qualified = REPORT_ROLE.find(name).is_none_or(|m| m.start() != 0)
                    && !Scope::parse(name).is_qualified();
            }
            // A numeric caption stayed in both historical signatures. Its
            // inner qualifiers still matter when checking a paraphrase.
            if bare.len() == rest.len() && !label.ends_with(|c: char| c.is_ascii_digit()) {
                bare = body;
                if text.len() == rest.len() {
                    single = body;
                }
                if !qualified {
                    visible = body;
                }
            }
            rest = body;
        }
        let qualifier = if qualified {
            &visible[..visible.len() - rest.len()]
        } else {
            ""
        };
        ([visible, single, bare], qualifier)
    }

    pub(super) fn body(self, text: &str) -> &str {
        Self::parse(text).0[self as usize]
    }
}

impl Fact {
    fn read(&self, mode: Captions) -> &str {
        &self.text[self.start[mode as usize]..]
    }
}

impl Row {
    fn record(&mut self, text: &str) {
        let (parts, qualifier) = Captions::parse(text);
        let bytes = |s: &str| {
            s.chars()
                .filter(|c| !c.is_whitespace())
                .map(char::len_utf8)
                .sum()
        };
        self.facts.push(Fact {
            text: plain(text),
            start: parts.map(|rest| bytes(&text[..text.len() - rest.len()])),
            qualifier_len: bytes(qualifier),
        });
    }
}

struct Sentence {
    correction: bool,
    quoted: bool,
    line: usize,
    text: String,
    clauses: Vec<Clause>,
}

// A contrary clause has exactly one scope. Only an exclusive reassignment
// may challenge a predecessor that isn't named in the sentence.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Relation {
    Affirm,
    Deny,
    Unrelated,
    Replace,
}

struct Clause {
    cause: String,
    effect: String,
    relation: Relation,
}

fn plain(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub(super) const PREDICATES: [&str; 7] =
    ["导致", "触发", "引起", "引发", "造成", "caused", "cause"];

// Split an assertion from its caption without cutting numbers in the
// assertion itself (times, ratios and identifiers).
pub(super) fn split_caption(text: &str) -> (&str, &str) {
    for (i, separator) in text.rmatch_indices(['：', ':']) {
        let (left, right) = (&text[..i], &text[i + separator.len()..]);
        let digit = |ch: char| ch.is_ascii_digit();
        if !left.ends_with(digit) || !right.starts_with(digit) {
            return (left, right);
        }
    }
    ("", text)
}

// Evaluate stance on the proposition, after separating any report captions.
// Neither asking about a negation nor denying knowledge of it retracts a fact.
fn hypothetical(text: &str) -> bool {
    static MODAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^(?:若|假[如设]|如果|倘若|一旦|当.+时[，,]|怀疑|预测|不能(?:认为|断言|排除)|",
            r"(?:无|没有)(?:证据|人)(?:表明|证明|声称)|if\b|suppose\b)"
        ))
        .unwrap()
    });
    MODAL.is_match(split_caption(text).1.trim_start())
}

static VERDICT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?:[”」’"](?:这[一条]?|的)?|这[一条]?|该|上述|以上|的)(?:说法|结论|表述|判断)?"#,
        r"(?:已被|被|已|是)?(?:证伪|否定|推翻|撤回|作废|不成立|不属实|不正确|有误|错误)的?$"
    ))
    .unwrap()
});

// A standalone verdict belongs to the preceding proposition, including
// across a soft wrap. A question or a named different claim is independent.
fn standalone_verdict(text: &str) -> Option<&str> {
    // Scope a verdict to its first clause. Further sentences on the
    // same physical row do not change what the verdict refers to.
    let sentence = text.split(['。', '！', '.', '!', '；', ';']).next()?.trim();
    if sentence.ends_with(['?', '？']) {
        return None;
    }
    let text = sentence.split(['，', ',']).next()?.trim();
    let (label, body) = split_caption(text);
    let body = body.trim_start();
    if !label.is_empty() && !is_correction(label) {
        return None;
    }
    VERDICT
        .find(body)
        .filter(|m| m.start() == 0)
        .map(|m| m.as_str())
}

impl Clause {
    fn new(cause: &str, effect: &str, relation: Relation) -> Self {
        Self {
            cause: cause.into(),
            effect: effect.into(),
            relation,
        }
    }

    fn parse<'a>(
        text: &'a str,
        previous: &'a str,
        next: &str,
        correcting: bool,
    ) -> Option<(&'a str, &'a str, Relation)> {
        use Relation::*;
        // First isolate the proposition. A verdict on a negative statement
        // neither disproves nor establishes the positive directed relationship.
        static PREFIX: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^(?:并非|并?不是|不再是|不存在)|误以为|已排除(?:了)?").unwrap()
        });
        let body = split_caption(text).1;
        // “不存在因果关系” is the predicate of the preceding pair,
        // unlike a negation attached to a complete proposition.
        let prefix = PREFIX
            .find(body)
            .filter(|m| !body[m.end()..].ends_with("关系"));
        let body = prefix
            .map_or(body, |m| &body[m.end()..])
            .trim_start_matches(['“', '「', '‘', '"']);
        let verdict = VERDICT.find(body);
        let rejected = verdict.is_some() || standalone_verdict(next).is_some();
        let body = verdict.map_or(body, |m| body[..m.start()].trim_end_matches(['，', ',']));
        let body = if prefix.is_some() {
            body.strip_suffix("的可能")
                .or_else(|| body.strip_suffix("的情况"))
                .unwrap_or(body)
        } else {
            body
        };
        let (cause, effect, mut relation) =
            Self::relationship(body, split_caption(previous).1, correcting)?;
        if cause.is_empty() || effect.is_empty() {
            return None;
        }
        if prefix.is_some() || rejected {
            if !matches!(relation, Affirm | Replace) || prefix.is_some() && rejected {
                return None;
            }
            relation = Deny;
        }
        Some((cause, effect, relation))
    }

    fn relationship<'a>(
        text: &'a str,
        previous: &'a str,
        correcting: bool,
    ) -> Option<(&'a str, &'a str, Relation)> {
        use Relation::*;
        static UNRELATED: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?:之间)?(?:(?:仅|只是)(?:同时|先后)发生|并?无关|并?(?:无|没有|不存在)(?:直接)?(?:因果)?关系|的?因果关系不成立)$").unwrap()
        });
        if let Some(m) = UNRELATED.find(text) {
            // A comma may separate a pair of simultaneous events from the
            // conclusion about that pair. Never guess a missing participant.
            static TIMING: LazyLock<Regex> =
                LazyLock::new(|| Regex::new(r"(?:仅|只是)?(?:同时|先后)发生$").unwrap());
            let pair = if m.start() == 0 {
                previous
            } else {
                &text[..m.start()]
            };
            let pair = TIMING.find(pair).map_or(pair, |m| &pair[..m.start()]);
            let (a, b) = pair.rsplit_once(['与', '和', '跟'])?;
            let a = if a.is_empty() {
                previous.rsplit_once("导致").map_or(previous, |p| p.1)
            } else {
                a
            };
            return Some((a, b, Unrelated));
        }
        if let Some((a, b)) = text.split_once("unrelatedto") {
            return Some((a.trim_end_matches("was"), b, Unrelated));
        }

        // Identify the direction before testing a replacement. A negative
        // assignment rejects the named cause, never the other parents.
        let passive = |arg: &'a str| {
            let stem = arg.strip_suffix('的').unwrap_or(arg);
            PREDICATES
                .into_iter()
                .filter(|p| !p.is_ascii())
                .chain(["所致"])
                .find_map(|p| stem.strip_suffix(p))
        };
        static NEGATIVE: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"并非|并?不是|不再是|notcausedby").unwrap());
        if let Some(m) = NEGATIVE.find(text) {
            let (left, right) = (&text[..m.start()], &text[m.end()..]);
            if let Some(effect) = right.strip_suffix("的原因") {
                return Some((left, effect.trim_start_matches("导致"), Deny));
            }
            let cause = right
                .strip_prefix('由')
                .or_else(|| right.strip_prefix("因为"))
                .or_else(|| right.strip_prefix('因'));
            let subject = passive(cause.unwrap_or(right))
                .or(cause)
                .or_else(|| m.as_str().is_ascii().then_some(right))?;
            return Some((subject, left, Deny));
        }

        let replacing = correcting
            || text.contains("唯一")
            || text.contains("实际原因")
            || text.contains("改由");
        if replacing
            || text.contains("原因")
            || text.contains("因为")
            || text.contains('由')
            || text.contains("causedby")
        {
            static ROLE: LazyLock<Regex> = LazyLock::new(|| {
                Regex::new(r"的?(?:唯一|实际|真正)?(?:根因|(?:触发)?原因|触发源|触发条件)[是为]")
                    .unwrap()
            });
            let named = ROLE.find(text);
            let exclusive = named.is_some_and(|r| r.as_str().contains("唯一"));
            let assignment = named
                .map(|m| (&text[..m.start()], &text[m.end()..]))
                .or_else(|| text.split_once("是因为"))
                .or_else(|| text.strip_prefix("因为").map(|cause| (previous, cause)))
                .or_else(|| text.split_once("causedby"))
                .or_else(|| {
                    text.split_once(['是', '为'])
                        .filter(|(_, s)| passive(s).is_some())
                })
                .or_else(|| {
                    text.split_once('由')
                        .filter(|(_, s)| replacing || passive(s).is_some())
                })
                .or_else(|| {
                    text.split_once('系')
                        .filter(|(e, _)| replacing && !e.ends_with('关'))
                });
            if let Some((effect, cause)) = assignment {
                let effect = if effect.is_empty() && exclusive {
                    previous.split_once(['由', '系'])?.0
                } else {
                    effect.trim_end_matches(['改', '实'])
                };
                if !effect.ends_with(['非', '是', '也', '还', '亦']) {
                    let cause = passive(cause).unwrap_or(cause);
                    return Some((cause, effect, if replacing { Replace } else { Affirm }));
                }
            }
        }
        // Negation modifies the causal predicate, not an argument.
        static NEGATION: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?:(?:实际上?)?(?:从来|从|并)?(?:不(?:可能|能|会|再|应)?|未|没有)(?:直接)?|didnot)$").unwrap()
        });
        let (a, b) = PREDICATES
            .iter()
            .find_map(|p| text.split_once(p))
            .or_else(|| {
                text.split_once("影响")
                    .filter(|(a, _)| NEGATION.is_match(a))
            })?;
        let a = a
            .strip_prefix('因')
            .and_then(|arg| arg.strip_suffix('而'))
            .unwrap_or(a);
        Some(match NEGATION.find(a) {
            Some(m) => (&a[..m.start()], b, Deny),
            None => (a, b.trim_start_matches('的'), Affirm),
        })
    }

    // A replacement supports its named cause and excludes a different
    // predecessor. Keep one clause for both lookups.
    fn applies(&self, denial: bool) -> bool {
        match self.relation {
            Relation::Affirm => !denial,
            Relation::Deny | Relation::Unrelated => denial,
            Relation::Replace => true,
        }
    }

    // Normalize both voices before assigning polarity. A named exclusion
    // changes just that cause. It can occur inside either argument or on
    // either side of a comma, independently of the passive verb ending.
    fn statements(
        text: &str,
        correction: bool,
        review: bool,
        scope: Scope,
        directions: &mut Option<BTreeSet<(Scope, String, String)>>,
    ) -> Vec<Self> {
        use Relation::*;
        // Parse a contrast as a single operator before identifying the
        // passive copula or the negation of an entire proposition.
        let normalized;
        let text = if text.contains("而不是") {
            normalized = text.replace("而不是", "而非");
            &normalized
        } else {
            text
        };
        let mut clauses = Vec::new();
        let mut previous = "";
        let mut parts = text.split(['，', ',']).peekable();
        while let Some(part) = parts.next() {
            let next = parts.peek().copied().unwrap_or_default();
            let before = previous;
            previous = part;
            let neighbors = [before, next];
            let mut excluded = neighbors.into_iter().find_map(|part| {
                let arg = part
                    .strip_prefix("而非")
                    .or_else(|| part.strip_prefix("并非"))
                    .or_else(|| part.split_once("已排除").map(|p| p.1))?;
                Some(arg.trim_start_matches('了').trim_end_matches("这一原因"))
            });
            let Some((mut cause, effect, mut relation)) = Self::parse(
                part,
                before,
                next,
                correction || review || excluded.is_some(),
            ) else {
                continue;
            };
            if matches!(relation, Affirm | Replace) {
                if let Some((positive, negative)) = cause.split_once("而非") {
                    cause = positive;
                    excluded = Some(negative);
                }
                let reversed = directions.as_mut().is_some_and(|seen| {
                    seen.insert((scope, cause.into(), effect.into()));
                    seen.contains(&(scope, effect.into(), cause.into()))
                });
                if relation == Replace || correction && clauses.is_empty() {
                    // A reversal disputes the opposite hop alone. A coordinated
                    // assignment does not exclude other causes, unless explicit.
                    let additive = |s: &str| {
                        s.trim_end_matches("可能")
                            .trim_end_matches(['会', '可'])
                            .ends_with(['也', '还', '亦'])
                    };
                    let coordinated = neighbors.iter().any(|part| {
                        part.contains("原因")
                            || part.contains("不排除")
                            || part.contains(effect) && PREDICATES.iter().any(|p| part.contains(p))
                    });
                    relation = if part.contains("唯一")
                        || !reversed
                            && excluded.is_none()
                            && !coordinated
                            && !additive(cause)
                            && !additive(effect)
                    {
                        Replace
                    } else {
                        Affirm
                    };
                }
                if let Some(old) = excluded {
                    clauses.push(Self::new(old, effect, Deny));
                }
                if correction {
                    clauses.push(Self::new(effect, cause, Deny));
                }
            }
            clauses.push(Self::new(cause, effect, relation));
        }
        clauses
    }

    fn matches(&self, cause: &str, effect: &str, subject: &str, text: &str, denial: bool) -> bool {
        // Match complete arguments. An omitted shared subject is fine.
        // Another named pump or an action changing the result is not.
        let names = |arg: &str, event: &str| {
            let name = arg
                .split_once('是')
                .map_or(arg, |(s, _)| s)
                .trim_end_matches("确实")
                .trim_end_matches("也会")
                .trim_end_matches("触发")
                .trim_end_matches("was")
                .trim_start_matches('了');
            if name == event {
                return true;
            }
            if let Some(prefix) = name.strip_suffix(event) {
                static REPORT: LazyLock<Regex> = LazyLock::new(|| {
                    Regex::new(
                        r"^(?:这次的?|本次|复核发现|据称|此前|复测|最终|确认|已确认|说明|更正|[“「‘])+$",
                    )
                    .unwrap()
                });
                return prefix == subject
                    || REPORT.is_match(prefix)
                    || Scope::parse(prefix).is_qualified();
            }
            denial && name.chars().count() >= 2 && event.starts_with(name) && text.contains(event)
        };
        let named = |arg: &str, event: &str| {
            arg == event
                || arg
                    .trim_start_matches("是由")
                    .trim_start_matches(['是', '由'])
                    .trim_end_matches("共同")
                    .trim_end_matches("共同作用")
                    .split(['和', '与', '及', '、'])
                    .any(|a| names(a, event))
        };
        if denial && self.relation == Relation::Replace {
            return names(&self.effect, effect) && !named(&self.cause, cause);
        }
        (named(&self.cause, cause) && names(&self.effect, effect))
            || (self.relation == Relation::Unrelated
                && names(&self.cause, effect)
                && names(&self.effect, cause))
    }
}

// A label on one endpoint cannot supply the prefix of a site or
// identifier on the other endpoint.
fn subject_scope(cause: &str, effect: &str) -> Scope {
    let mut scope = Scope::parse(cause);
    scope.include(Scope::parse(effect));
    scope
}

fn events(cause: &str, effect: &str) -> (String, String, String) {
    let argument = |s: &str| plain(s.trim_end_matches(['。', '！', '.', '!']));
    let (c, e) = (argument(cause), argument(effect));
    let common = c
        .chars()
        .zip(e.chars())
        .take_while(|(a, b)| a == b)
        .map(|(ch, _)| ch.len_utf8())
        .sum::<usize>();
    let subject = if c[common..].chars().count() >= 2 && e[common..].chars().count() >= 2 {
        c[..common].to_owned()
    } else {
        String::new()
    };
    let event = |s: String| {
        let arg = s[subject.len()..]
            .trim_start_matches("触发")
            .trim_end_matches("触发");
        if arg.len() == s.len() {
            s
        } else {
            arg.to_owned()
        }
    };
    let c = event(c);
    let e = event(e);
    // A result may include the subject in its label ("stop triggered alarm").
    let result = e
        .strip_prefix(&c)
        .and_then(|tail| tail.strip_prefix("触发"))
        .map(str::to_owned)
        .unwrap_or(e);
    (c, result, subject)
}

pub(super) fn is_statement(text: &str) -> bool {
    plain(text)
        .split(['，', ',', '。', '.', '！', '!', '？', '?', '；', ';'])
        .any(|part| Clause::parse(part, "", "", true).is_some())
}

pub(super) fn is_correction(label: &str) -> bool {
    label.contains("更正") || label.contains("修正") || label.contains("勘误")
}

// A disposition qualifies a claim or a report, not every noun in
// a heading. Match it at a grammatical boundary ("错误记录" vs "错误码").
fn disposition(label: &str, caption: bool) -> bool {
    let label = label
        .trim()
        .trim_end_matches(['。', '.', '！', '!', '：', ':'])
        .trim_end_matches("如下");
    if label.is_empty() {
        return false;
    }
    // A description names the report, regardless of modifiers. A verdict
    // with its own subject in prose refers back to that subject.
    static REPORT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?:作废|撤回|假设|错误|演练|误报|非真实|失效)的?旧?(?:说法|结论|记录|报告|情况|示例|场景|案例)$",
            r"|(?:假设|演练|误传|反例)$",
        )).unwrap()
    });
    static STATUS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?:^|[：:，,（(]|已被?|被|(?:前文|原?(?:结论|说法|记录))(?:已被?|被)?)",
            r"(?:证伪|否定|失效|撤[回销]|作废|推翻|否认|误传|误报|不成立|不属实|错误",
            r"|(?:并|绝)?(?:非|不是)(?:事实|真实|实情)",
            r"|(?:仅|只)?(?:是|为)?(?:演练|假设|猜想|猜测|推测)|假如|如果|疑似|待(?:确认|核实|复核)|未经?证实)[）)]?$",
        )).unwrap()
    });
    STATUS
        .find(label)
        .is_some_and(|m| caption || m.start() == 0)
        || REPORT.is_match(label)
}

pub(super) fn qualified(label: &str) -> bool {
    label.split(['：', ':']).any(|part| disposition(part, true))
}

pub(super) fn report_marker(text: &str) -> bool {
    if text.starts_with('#') || text.ends_with(['：', ':']) {
        return qualified(text.trim_start_matches('#'));
    }
    disposition(split_caption(text).1, false)
}

pub(super) static REPORT_ROLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?i)(?:(?:原始|详细|补充|情况)?(?:记录|报告|说明|补录|备注|附注|复核|更正|修正|勘误)",
        r"|(?:^|\s+)(?:report|notes?|summary|findings|update[d]?|correction))$"
    ))
    .unwrap()
});

pub(super) fn fact_text(text: &str) -> &str {
    Captions::Current.body(text)
}

fn caption(text: &str) -> Option<(&str, &str)> {
    let report = text.strip_prefix("记录 ").map(|body| ("记录", body));
    if let Some((label, body)) = text.split_once(['：', ':']) {
        if !body.trim().is_empty()
            && !qualified(label)
            && !is_correction(label)
            && label
                .chars()
                .all(|c| c.is_alphanumeric() || c.is_whitespace())
        {
            // Times do not introduce captions. A standalone report prefix
            // before a number was stripped even by the oldest reader.
            if label.ends_with(|c: char| c.is_ascii_digit())
                && (report.is_some() || body.starts_with(|c: char| c.is_ascii_digit()))
            {
                return report;
            }
            return Some((label, body.trim_start()));
        }
    }
    report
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
        let mut directions = (structure.corrections.contains(&true)
            || structure.prose.iter().any(|t| is_correction(t)))
        .then(BTreeSet::new);
        let mut paragraph = false;
        let mut next = 0;
        while next < structure.prose.len() {
            let i = next;
            next += 1;
            // An inherited disposition also rules out the literal row as
            // evidence. Older proofs only know the bytes of that row.
            paragraph &= structure.continues[i];
            if paragraph || structure.restricted[i] {
                continue;
            }
            // A soft line break may wrap a sentence. Keep physical lines
            // for navigation and index the observation only once.
            let mut line = std::borrow::Cow::Borrowed(structure.prose[i].trim());
            while next < structure.prose.len() && !line.is_empty() {
                // A verdict can be its own paragraph or list item. Only
                // whitespace may intervene, never a heading or code block.
                let j = if structure.prose[next].is_empty() {
                    let Some(line) =
                        source.physical_line(source.proof_span(next + 1, next + 1).start)
                    else {
                        break;
                    };
                    line - 1
                } else {
                    next
                };
                let following = structure.prose[j].trim();
                if following.is_empty()
                    || structure.quoted[j] != structure.quoted[i]
                    || structure.sections[j] != structure.sections[i]
                    || structure.scopes[j].conflicts(structure.scopes[i])
                    || structure.restricted[j]
                    || line.ends_with(['？', '?', '：', ':', '；', ';'])
                {
                    break;
                }
                let finished = line.ends_with(['。', '！', '.', '!']);
                if standalone_verdict(following).is_some() {
                    if !finished {
                        line.to_mut().push('。');
                    }
                } else if finished || !structure.continues[j] {
                    break;
                }
                line.to_mut().push_str(following);
                next = j + 1;
            }
            // A citation can start on a continuation row (e.g. after a
            // one-line report label). Keep its physical text addressable.
            for j in i + 1..next {
                let raw = structure.prose[j].trim();
                let text = fact_text(raw);
                if text.is_empty() {
                    continue;
                }
                out.rows[j].visible = Some(blake3::hash(
                    super::evidence::passage_line(text, true).as_bytes(),
                ));
                out.rows[j].record(raw.trim_end_matches(['。', '！', '.', '!']));
            }
            let row = &mut out.rows[i];
            row.end = next;
            if !line.is_empty() {
                row.visible = Some(blake3::hash(
                    super::evidence::passage_line(fact_text(&line), true).as_bytes(),
                ));
            }
            let mut sentences = line
                .split_sentence_bounds()
                .flat_map(|s| s.split(['；', ';']))
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .peekable();
            while let Some(raw) = sentences.next() {
                let label = split_caption(raw).0;
                let correction = structure.corrections[i]
                    || is_correction(label)
                    || raw
                        .split_once(['，', ','])
                        .is_some_and(|p| is_correction(p.0));
                let labeled = qualified(label);
                let retracted =
                    paragraph || raw.ends_with(['?', '？']) || labeled || hypothetical(raw);
                let raw = raw.trim_end_matches(['。', '！', '.', '!', '?', '？']);
                if raw.is_empty() {
                    continue;
                }
                let mut text = plain(raw);
                // A standalone verdict qualifies the immediately preceding
                // proposition. It must not negate the other hops on the row.
                if let Some(next) = sentences.peek().and_then(|s| standalone_verdict(s)) {
                    text.push_str(next);
                }
                if retracted {
                    out.rows[i].record(&format!("?{text}"));
                    paragraph |= labeled;
                    continue;
                }
                out.rows[i].record(raw);
                let clauses = Clause::statements(
                    &text,
                    correction,
                    label.contains("复核"),
                    structure.scopes[i],
                    &mut directions,
                );
                // A caption can be a complete sentence of its own. Apply
                // its stance before considering the next statement.
                if out.rows[i].facts.len() == 1 {
                    paragraph |= labeled || clauses.is_empty() && report_marker(raw);
                }
                if clauses.is_empty() {
                    continue;
                }
                if clauses.iter().any(|c| c.relation == Relation::Replace) {
                    out.replacements
                        .extend(text.chars().zip(text.chars().skip(1)));
                }
                for (denial, index) in [(false, &mut out.by_term), (true, &mut out.disputes)] {
                    if !clauses.iter().any(|c| c.applies(denial)) {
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
                    quoted: structure.quoted[i],
                    line: i + 1,
                    text,
                    clauses,
                });
            }
        }
        out
    }

    pub(super) fn observations(&self, line: usize) -> impl Iterator<Item = blake3::Hash> + '_ {
        let row = &self.rows[line - 1];
        row.facts.iter().flat_map(|fact| {
            fact.start
                .into_iter()
                .enumerate()
                .filter(|(i, pos)| !fact.start[..*i].contains(pos))
                .map(|(_, pos)| blake3::hash(&fact.text.as_bytes()[pos..]))
        })
    }

    pub(super) fn has_previous(&self, start: usize, end: usize) -> bool {
        self.rows[start - 1..end]
            .iter()
            .flat_map(|r| &r.facts)
            .any(|fact| fact.start != [fact.start[0]; 3])
    }

    // Reuse the same normalized prefixes used for signing. A legacy
    // statement may identify a subject that the event index does not.
    pub(super) fn qualifier(&self, first: usize, last: usize, pair: (&str, &str)) -> Option<&str> {
        let (cause, effect, _) = events(pair.0, pair.1);
        let mut subjects = self
            .rows
            .get(first.checked_sub(1)?..last)?
            .iter()
            .flat_map(|row| &row.facts)
            .filter(|fact| {
                let text = fact.read(Captions::Current);
                fact.qualifier_len > 0 && (text.contains(&cause) || text.contains(&effect))
            })
            .map(|fact| &fact.read(Captions::Current)[..fact.qualifier_len]);
        let subject = subjects.next().unwrap_or_default();
        subjects.all(|s| s == subject).then_some(subject)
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
        mode: Captions,
    ) -> Option<(usize, &str, bool)> {
        let (a, b, _) = events(pair.0, pair.1);
        let mut landmark = None;
        let mut qualified = false;
        let mut at = start - 1;
        while at < end {
            let line = at + 1;
            let row = &self.rows[at];
            at = row.end.max(at + 1);
            let relevant = |s: &Fact| s.read(mode).contains(&a) || s.read(mode).contains(&b);
            let filter = row.facts.len() > 1 && row.facts.iter().any(relevant);
            for item in row.facts.iter().filter(|s| !filter || relevant(s)) {
                let fact = item.read(mode);
                qualified |= mode == Captions::Current && item.qualifier_len > 0;
                hash.update(fact.as_bytes()).update(&[0]);
                if landmark.is_none() || line == pivot {
                    landmark = Some((line, fact));
                }
            }
        }
        landmark.map(|(line, fact)| (line, fact, qualified))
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
        let (c, e, _) = events(cause, effect);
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
                .any(|a| a.relation == Relation::Deny && a.cause.ends_with(&c));
            return directed.then_some(Uncertain);
        }
        let affirmed = self.supports(cause, effect, start, end);
        let denied = self
            .scan(cause, effect, Search::Dispute, start..=end, start)
            .next()
            .is_some();
        match decision {
            Confirm if affirmed => Some(Confirm),
            Withdraw if denied => Some(Withdraw),
            _ if denied => Some(Uncertain),
            // An uncertain vote needs a challenged relation in one
            // observation. A title or an index may name both events.
            _ if !affirmed
                && self.rows[start - 1..end]
                    .iter()
                    .flat_map(|r| &r.facts)
                    .map(|fact| fact.read(Captions::Current))
                    .any(|fact| {
                        static DISPUTE: LazyLock<Regex> = LazyLock::new(|| {
                            Regex::new(r"未(?:确认|证实)|待(?:确认|核实|复核)|存疑|排除").unwrap()
                        });
                        !fact.starts_with('?')
                            && (fact.contains("因果关系") || fact.contains("影响"))
                            && fact.contains(&c)
                            && fact.contains(&e)
                            && DISPUTE.is_match(fact)
                    })
                && self
                    .scan(effect, cause, Search::Dispute, start..=end, start)
                    .next()
                    .is_none() =>
            {
                Some(Uncertain)
            }
            _ => None,
        }
    }

    fn scan<'a>(
        &'a self,
        cause: &str,
        effect: &str,
        search: Search,
        range: std::ops::RangeInclusive<usize>,
        anchor: usize,
    ) -> impl Iterator<Item = &'a Sentence> + 'a {
        let (scope, section) = self
            .rows
            .get(anchor.wrapping_sub(1))
            .map(|r| r.context)
            .unwrap_or_default();
        let denial = matches!(search, Search::Dispute);
        let terms = if denial {
            &self.disputes
        } else {
            &self.by_term
        };
        let (c, e, subject) = if terms.is_empty() {
            Default::default()
        } else {
            events(cause, effect)
        };
        // Only a replacement can omit the old cause. Otherwise use terms
        // from both ends even for disputes about a very common result.
        let ids = |t| terms.get(&t).map_or(&[][..], Vec::as_slice);
        let pairs = e.chars().zip(e.chars().skip(1));
        let extra = if denial && pairs.clone().all(|term| self.replacements.contains(&term)) {
            ""
        } else {
            &c
        };
        let exact = if c.is_empty() || e.is_empty() {
            &[][..]
        } else {
            // Repeated incident reports often use the same words on every
            // row. Add an incident posting list only for an out-of-range lookup.
            let incident = matches!(search, Search::SameIncident).then(|| {
                let by_scope = self.by_incident.get_or_init(|| {
                    let mut index = BTreeMap::<_, Vec<_>>::new();
                    for (id, s) in self.sentences.iter().enumerate() {
                        let scope = self.rows[s.line - 1].context.0;
                        if scope.numbered() {
                            index.entry(scope).or_default().push(id);
                        }
                    }
                    index
                });
                by_scope.get(&scope).map_or(&[][..], Vec::as_slice)
            });
            pairs
                .chain(extra.chars().zip(extra.chars().skip(1)))
                .map(ids)
                .chain(incident)
                .min_by_key(|v| v.len())
                .unwrap_or_default()
        };
        let a = exact.partition_point(|&i| self.sentences[i].line < *range.start());
        let b = exact.partition_point(|&i| self.sentences[i].line <= *range.end());
        let mut expected = scope;
        if a < b {
            expected.include(subject_scope(cause, effect));
        }
        exact[a..b]
            .iter()
            .rev()
            .map(move |&id| &self.sentences[id])
            .filter(move |s| {
                let (other, heading) = self.rows[s.line - 1].context;
                if (s.quoted && anchor != s.line)
                    || (anchor > 0
                        && section != heading
                        && !s.correction
                        && !scope.same_incident(other))
                    || !s
                        .clauses
                        .iter()
                        .any(|a| a.applies(denial) && a.matches(&c, &e, &subject, &s.text, denial))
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
        self.dispute_lines(cause, effect, 0).map(|(line, _)| line)
    }

    pub(super) fn dispute_lines<'a>(
        &'a self,
        cause: &str,
        effect: &str,
        anchor: usize,
    ) -> impl Iterator<Item = (usize, usize)> + 'a {
        self.scan(cause, effect, Search::Dispute, 1..=usize::MAX, anchor)
            .map(|s| (s.line, self.end(s.line)))
    }

    // The order of disputed statements cannot change a human decision.
    pub(super) fn disputes(
        &self,
        cause: &str,
        effect: &str,
        anchor: usize,
        mode: Captions,
    ) -> BTreeSet<&str> {
        self.scan(cause, effect, Search::Dispute, 1..=usize::MAX, anchor)
            .map(|s| mode.body(&s.text))
            .collect()
    }

    pub(super) fn conflict(
        &self,
        cause: &str,
        effect: &str,
        anchor: usize,
    ) -> Option<(usize, &str)> {
        self.scan(cause, effect, Search::Dispute, 1..=usize::MAX, anchor)
            .next()
            .map(|s| (s.line, s.text.as_str()))
    }

    // A directed statement may be a separate observation from the
    // endpoint. Keep its own range and the incident of the original point.
    pub(super) fn statement(
        &self,
        cause: &str,
        effect: &str,
        anchor: usize,
        span: (usize, usize),
    ) -> Option<(usize, usize)> {
        if self.conflict(cause, effect, anchor).is_some() {
            return None;
        }
        self.locate_statement(cause, effect, anchor, span)
    }

    // A dispute prevents inference but cannot hide the original assertion
    // when the user compares the two passages.
    pub(super) fn locate_statement(
        &self,
        cause: &str,
        effect: &str,
        anchor: usize,
        (first, last): (usize, usize),
    ) -> Option<(usize, usize)> {
        let scope = self.rows.get(anchor.checked_sub(1)?)?.context.0;
        if first == 0 || last < first {
            return None;
        }
        let at = |s: &Sentence| self.rows[s.line - 1].context.0;
        let hit = self
            .scan(cause, effect, Search::Support, first..=last, anchor)
            .find(|s| scope.compatible_report(at(s)))
            .or_else(|| {
                // An unchanged citation may still point to the original observation.
                // Only one matching statement of the same numbered incident may
                // supply evidence outside it, including after a line move.
                if !scope.numbered() {
                    return None;
                }
                let mut hits = self
                    .scan(cause, effect, Search::SameIncident, 1..=usize::MAX, anchor)
                    .filter(|s| scope.same_incident(at(s)));
                let one = hits.next()?;
                hits.all(|s| s.line == one.line).then_some(one)
            })?;
        Some((hit.line, self.end(hit.line)))
    }

    pub(super) fn supports(&self, cause: &str, effect: &str, start: usize, end: usize) -> bool {
        self.positive_statement(cause, effect, start, end)
            && self.conflict(cause, effect, start).is_none()
    }

    pub(super) fn positive_statement(
        &self,
        cause: &str,
        effect: &str,
        start: usize,
        end: usize,
    ) -> bool {
        self.scan(cause, effect, Search::Support, start..=end, start)
            .next()
            .is_some()
    }

    // A standalone retraction qualifies the preceding assertion for
    // inference. When reviewing that signed assertion, the original clause
    // and its separate verdict must both remain visible. A denial by
    // itself (including a negated verb) has no affirmative clause.
    pub(super) fn review_statement(
        &self,
        cause: &str,
        effect: &str,
        start: usize,
        end: usize,
    ) -> bool {
        if self.positive_statement(cause, effect, start, end) {
            return true;
        }
        let (c, e, subject) = events(cause, effect);
        self.rows
            .get(start.saturating_sub(1)..end)
            .unwrap_or_default()
            .iter()
            .any(|row| {
                row.facts.windows(2).any(|facts| {
                    let text = &facts[0].text;
                    !text.starts_with('?')
                        && standalone_verdict(&facts[1].text).is_some()
                        && Clause::statements(text, false, false, row.context.0, &mut None)
                            .iter()
                            .any(|clause| {
                                clause.applies(false)
                                    && clause.matches(&c, &e, &subject, text, false)
                            })
                })
            })
    }

    /// An implicit observation may still be usable. A non-assertion or
    /// an explicitly reversed claim cannot establish a new directed hop.
    pub(super) fn vetoes(&self, cause: &str, effect: &str, start: usize, end: usize) -> bool {
        let Some(rows) = start.checked_sub(1).and_then(|a| self.rows.get(a..end)) else {
            return true;
        };
        let mut facts = rows
            .iter()
            .flat_map(|row| &row.facts)
            .map(|fact| fact.read(Captions::Current));
        if facts.clone().any(|s| s.starts_with('?')) {
            let (a, b, _) = events(cause, effect);
            if facts
                .clone()
                .any(|s| s.starts_with('?') && s.contains(&a) && s.contains(&b))
            {
                return !self.supports(cause, effect, start, end);
            }
            if !facts.any(|s| !s.starts_with('?') && (s.contains(&a) || s.contains(&b))) {
                return true;
            }
        }
        // The usual exact forward match needs no second term-index lookup.
        let at = self.sentences.partition_point(|s| s.line < start);
        let mut found = self.sentences[at..]
            .iter()
            .take_while(|s| s.line <= end)
            .flat_map(|s| &s.clauses)
            .filter(|c| c.applies(false))
            .peekable();
        found.peek().is_some()
            && !found.any(|c| {
                c.cause.eq_ignore_ascii_case(cause) && c.effect.eq_ignore_ascii_case(effect)
            })
            && self.supports(effect, cause, start, end)
            && !self.supports(cause, effect, start, end)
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
    fn a_dispute_requires_an_asserted_exclusion_in_the_same_incident() {
        let note = "甲厂事故 125：保险丝熔断导致PLC断电。";
        for (live, edits) in [
            (
                true,
                &[
                    "复核：PLC断电是因为电源故障，保险丝熔断也是原因之一。",
                    "更正：PLC断电是电源故障导致的，保险丝熔断是另一个原因。",
                    "更正：PLC断电的原因是电源故障和保险丝熔断。",
                    "甲厂事故125：如果保险丝熔断不是PLC断电的原因，需检查主电源。",
                    "更正：无证据表明保险丝熔断不是PLC断电的原因。",
                    "复核：不能断言保险丝熔断不是PLC断电的原因。",
                    "不能认为保险丝熔断与PLC断电无关。",
                    "保险丝熔断并非PLC断电的唯一原因。",
                    "甲厂事故 126：保险丝熔断和PLC断电之间没有因果关系。",
                ][..],
            ),
            (
                false,
                &[
                    "更正：保险丝熔断和PLC断电之间没有因果关系。",
                    "更正：保险丝熔断与 PLC 断电并无因果关系。",
                    "更正：保险丝熔断导致PLC断电，这一说法不成立。",
                    "更正：保险丝熔断导致PLC断电。该结论已撤回。",
                    "更正：PLC断电的根因是主电源故障。",
                    "更正：PLC断电改由烟雾传感器触发。",
                ][..],
            ),
        ] {
            for edit in edits {
                assert_eq!(
                    Assertions::index(&[note, edit]).supports("保险丝熔断", "PLC断电", 1, 1),
                    live,
                    "{edit}"
                );
            }
        }
        for role in ["", " update", " correction", " (correction)"] {
            for clause in [
                "PLC shutdown was not caused by fuse failure",
                "fuse failure did not cause PLC shutdown",
            ] {
                let line = format!("Incident 125{role}: {clause}.");
                let index =
                    Assertions::index(&["Incident 125: fuse failure caused PLC shutdown.", &line]);
                assert!(
                    !index.supports("fuse failure", "PLC shutdown", 1, 1),
                    "{line}"
                );
            }
        }
    }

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
        for text in [
            "备注：表格收录水压下降与停机保护的发生时间。",
            "说明：因果关系索引收录水压下降与停机保护的发生时间。",
            "水压下降与停机保护见附表。排除其他影响。",
            "如果水压下降与停机保护的因果关系存疑，请再复查。",
        ] {
            for vote in [Confirm, Withdraw, Uncertain] {
                assert_eq!(check(text, vote, true), None, "{text}");
            }
        }
        assert_eq!(
            check(
                "复测尚未确认水压下降与停机保护的因果关系。",
                Uncertain,
                true
            ),
            Some(Uncertain)
        );
        assert_eq!(check("水压下降导致停机保护。", Uncertain, true), None);
        assert_eq!(
            check("水压下降与停机保护无关。", Confirm, true),
            Some(Uncertain)
        );
    }

    #[test]
    fn active_and_passive_statements_authorize_only_the_named_direction() {
        for (a, b, text) in [
            ("水压下降", "保护停机", "保护停机由水压下降导致。"),
            ("水压下降", "保护停机", "因水压下降而触发保护停机。"),
            ("水压下降", "保护停机", "保护停机是因为水压下降。"),
            (
                "末班车在 19:30 发车。",
                "活动在 19:10 结束",
                "活动在 19:10 结束，因为末班车在 19:30 发车。",
            ),
            (
                "fuse failure",
                "PLC shutdown",
                "PLC shutdown was caused by fuse failure.",
            ),
        ] {
            let index = Assertions::index(&[text]);
            assert!(index.positive(a, b), "{text}");
            assert!(!index.positive(b, a), "{text}");
        }
        let index = Assertions::index(&["Pump-10 caused shutdown."]);
        assert!(!index.positive("Pump-1", "shutdown"));
        let index =
            Assertions::index(&["水压下降导致保护停机。", "更正：保护停机改由电机过热触发。"]);
        assert!(index.positive("电机过热", "保护停机"));
        assert!(!index.positive("水压下降", "保护停机"));
        assert!(!index.positive("保护停机", "电机过热"));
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
        for intro in ["备注：下面是培训反例。\n", "下面这项已被证伪："] {
            let example = format!("{intro}水压下降与停机保护无关。");
            let note = format!("水压下降导致停机保护。\n{example}");
            let lines: Vec<_> = note.lines().collect();
            assert!(Assertions::index(&lines).positive("水压下降", "停机保护"));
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

    #[test]
    fn named_attribution_is_directional_in_both_voices() {
        let (a, b, c) = ("水压下降", "停机保护", "电机过热");
        for text in [
            "更正：停机保护由电机过热而非水压下降触发。",
            "更正：停机保护由电机过热而不是水压下降触发。",
            "更正：停机保护由电机过热，而非水压下降触发。",
            "更正：停机保护由电机过热触发，而非水压下降。",
            "更正：是电机过热而不是水压下降导致停机保护。",
            "更正：停机保护的唯一原因是电机过热，水压下降仅同时发生。",
        ] {
            let x = Assertions::index(&[text]);
            assert!(x.positive(c, b) && !x.positive(a, b), "{text}");
            assert!(x.find(a, b).is_some() && x.find(c, b).is_none(), "{text}");
            assert_eq!(
                x.find("其他故障", b).is_some(),
                text.contains("唯一"),
                "{text}"
            );
        }
        let original = "水压下降触发停机保护。";
        for text in [
            "更正：水压下降由停机保护引发。",
            "更正：停机保护引发水压下降。",
        ] {
            let x = Assertions::index(&[original, text]);
            assert!(!x.positive(a, b) && x.positive(b, a), "{text}");
        }
        for text in [
            "更正：设备过载也可能导致停机保护。",
            "复核：停机保护由电机过热和水压下降触发。",
        ] {
            assert!(
                Assertions::index(&[original, text]).positive(a, b),
                "{text}"
            );
        }
    }

    #[test]
    fn a_verdict_follows_the_statement_across_prose_boundaries() {
        for separator in ["。", "。\n", "。\n\n", "。\n- ", "\n"] {
            for verdict in [
                "该结论已撤回。见下文。",
                "更正：上述结论不成立。",
                "该结论已撤回，实际由气温超标导致。",
            ] {
                let body = format!("水压下降触发停机保护{separator}{verdict}");
                let lines: Vec<_> = body.lines().collect();
                let index = Assertions::index(&lines);
                assert_eq!(
                    index.dispute_lines("水压下降", "停机保护", 1).next(),
                    Some((1, lines.len())),
                    "{body}"
                );
            }
        }
    }

    #[test]
    fn evidence_preserves_named_subjects_and_distinguishes_non_assertions() {
        let (a, b) = ("主泵水压下降", "主泵保护停机");
        let x = Assertions::index(&[
            "主泵水压下降导致主泵保护停机。",
            "副泵水压下降未导致副泵保护停机。",
        ]);
        assert!(x.positive(a, b));
        for text in [
            "主泵保护停机。副泵水压下降导致副泵保护停机。",
            "主泵水压下降导致解除主泵保护停机。",
        ] {
            assert!(!Assertions::index(&[text]).positive(a, b), "{text}");
        }
        for text in [
            "主泵水压下降导致主泵保护停机？",
            "主泵水压下降。主泵水压下降导致主泵保护停机？",
            "主泵保护停机导致主泵水压下降。",
            "假设：记录：主泵水压下降导致主泵保护停机。",
            "已撤回：主泵水压下降导致主泵保护停机。",
        ] {
            let x = Assertions::index(&[text]);
            assert!(x.vetoes(a, b, 1, 1) && !x.positive(a, b), "{text}");
        }
        assert!(!Assertions::index(&["主泵水压下降。"]).vetoes(a, b, 1, 1));
    }
}
