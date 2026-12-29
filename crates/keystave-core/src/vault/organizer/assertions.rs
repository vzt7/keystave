//! Conservative, directed matches of explicit source clauses. Shared by
//! the live projection and extraction. No matching based on word proximity.
use super::{occurrences::Scope, CorrectionDecision, SourceLines};
use std::collections::HashMap;

#[derive(Default)]
pub(in crate::vault) struct Assertions {
    sentences: Vec<Sentence>,
    context: Vec<(Scope, Option<blake3::Hash>)>,
    by_term: HashMap<(char, char), Vec<usize>>,
}

struct Sentence {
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

impl Clause {
    fn parse(text: &str, previous: &str) -> Option<Self> {
        // Exclusive assignments dispute other predecessors of the named
        // result. Do not require the replaced predecessor to be repeated.
        let correction = text
            .split_once(['：', ':'])
            .filter(|(label, _)| label.contains("更正") || label.contains("复核"))
            .map(|(_, body)| body);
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
            .or_else(|| correction?.split_once(['由', '系']));
        if let Some((effect, cause)) =
            assignment.filter(|(e, c)| !e.is_empty() && !c.is_empty() && !e.ends_with(['非', '是']))
        {
            return Some(Self {
                cause: cause.into(),
                effect: effect.trim_end_matches('的').into(),
                denial: true,
                symmetric: false,
                exclusive: true,
            });
        }
        let (left, right, denial, symmetric) = if let Some((a, b)) = text
            .strip_suffix("无关")
            .or_else(|| text.strip_suffix("没有因果关系"))
            .and_then(|s| s.rsplit_once('与').or_else(|| s.rsplit_once('和')))
            .or_else(|| text.split_once("unrelatedto"))
        {
            (if a.is_empty() { previous } else { a }, b, true, true)
        } else if let Some((a, b)) = ["并非由", "不是由", "notcausedby"]
            .iter()
            .find_map(|p| text.split_once(p))
        {
            (b, a, true, false)
        } else if let Some((a, b)) = text
            .strip_suffix("的原因")
            .and_then(|s| s.split_once("并非"))
        {
            (a, b, true, false)
        } else {
            let (a, b) = ["导致", "触发", "caused", "cause"]
                .iter()
                .find_map(|p| text.split_once(p))?;
            let negative = ["并未", "没有", "未", "不会", "didnot"]
                .iter()
                .find_map(|p| a.strip_suffix(p));
            (negative.unwrap_or(a), b, negative.is_some(), false)
        };
        // Preserve the assertion's status before removing the speaker or
        // subject prefix. A retracted quotation is not fresh support.
        let (label, argument) = left.rsplit_once(['：', ':']).unwrap_or(("", left));
        let denial = denial
            || label.contains("作废")
            || label.contains("错误")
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
            let subject = self
                .effect
                .rsplit(['：', ':'])
                .next()
                .unwrap_or_default()
                .trim_start_matches("本次");
            return !self.cause.contains(cause)
                && (names(subject, effect)
                    || subject.chars().count() >= 2 && effect.starts_with(subject));
        }
        (names(&self.cause, cause) && names(&self.effect, effect))
            || (self.symmetric && names(&self.cause, effect) && names(&self.effect, cause))
    }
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

impl Assertions {
    #[cfg(test)]
    fn index(lines: &[&str]) -> Self {
        Self::new(lines, &SourceLines::new(lines))
    }

    pub(super) fn new(lines: &[&str], source: &SourceLines) -> Self {
        let mut out = Self::default();
        let mut quotation = false;
        for (i, line) in lines.iter().enumerate() {
            if line.trim().is_empty() {
                out.context.push(Default::default());
                continue;
            }
            let retracted = quotation;
            quotation =
                line.contains("作废") && line.trim_end_matches(['。', '：', ':']).ends_with("如下");
            let n = i + 1;
            out.context
                .push((source.events.scope(n, n), source.section(n)));
            for raw in line.split(['。', '；', '！', '？', ';', '.']) {
                let text = plain(raw);
                // An explicit subject qualifies every coordinated clause.
                // Index the shared sentence once, including abbreviated names.
                let mut previous = "";
                let mut clauses = Vec::new();
                for part in text.split(['，', ',']) {
                    if let Some(mut clause) = Clause::parse(part, previous) {
                        if !clause.denial
                            && part
                                .split_once(['：', ':'])
                                .is_some_and(|(label, _)| label.contains("更正"))
                        {
                            clauses.push(Clause {
                                cause: clause.effect.clone(),
                                effect: clause.cause.clone(),
                                denial: true,
                                symmetric: false,
                                exclusive: false,
                            });
                        }
                        clause.denial |= retracted;
                        clauses.push(clause);
                    }
                    previous = part;
                }
                if clauses.is_empty() {
                    continue;
                }
                for term in text.chars().zip(text.chars().skip(1)) {
                    let ids = out.by_term.entry(term).or_default();
                    if ids.last() != Some(&out.sentences.len()) {
                        ids.push(out.sentences.len());
                    }
                }
                out.sentences.push(Sentence {
                    line: i + 1,
                    text,
                    clauses,
                });
            }
        }
        out
    }

    pub(super) fn denials(&self) -> impl Iterator<Item = &str> {
        self.sentences
            .iter()
            .filter(|s| s.clauses.iter().any(|c| c.denial))
            .map(|s| s.text.as_str())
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
        let scope = Scope::parse(&raw);
        let subject = Scope::parse(&format!("{cause} {effect}"));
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
        let denied = self.conflict(cause, effect, start).map(|(i, _)| i);
        match decision {
            Confirm if !affirmed || denied.is_some_and(|line| line >= start) => Some(Uncertain),
            Withdraw
                if !denied.is_some_and(|line| (start..=end).contains(&line))
                    && (affirmed
                        || self.scan(effect, cause, true, start..=end, start).is_some()) =>
            {
                None
            }
            _ => Some(decision),
        }
    }

    fn scan(
        &self,
        cause: &str,
        effect: &str,
        denial: bool,
        range: std::ops::RangeInclusive<usize>,
        anchor: usize,
    ) -> Option<&Sentence> {
        if self.sentences.is_empty() {
            return None;
        }
        let (c, e) = events(cause, effect);
        if c.is_empty() || e.is_empty() {
            return None;
        }
        let (scope, section) = self
            .context
            .get(anchor.wrapping_sub(1))
            .copied()
            .unwrap_or_default();
        // Look up the result for a correction. An exclusive new assignment
        // can omit the old cause, and may use a shortened event name.
        let ids = |t| self.by_term.get(&t).map_or(&[][..], Vec::as_slice);
        let term = if denial {
            ids(e.chars().zip(e.chars().skip(1)).next()?)
        } else {
            [&*c, &*e]
                .into_iter()
                .flat_map(|s| s.chars().zip(s.chars().skip(1)))
                .map(ids)
                .min_by_key(|v| v.len())?
        };
        let a = term.partition_point(|&i| self.sentences[i].line < *range.start());
        let b = term.partition_point(|&i| self.sentences[i].line <= *range.end());
        let term = term.get(a..b)?;
        let mut subject = None;
        term.iter().rev().map(|&id| &self.sentences[id]).find(|s| {
            let (other, heading) = self.context[s.line - 1];
            if matches!((section,heading),(Some(a),Some(b)) if a!=b)
                || !s
                    .clauses
                    .iter()
                    .any(|a| a.denial == denial && a.matches(&c, &e, &s.text))
            {
                return false;
            }
            let expected = *subject.get_or_insert_with(|| {
                let mut id = Scope::parse(&format!("{cause} {effect}"));
                if anchor > 0 {
                    id.include(scope);
                }
                id
            });
            !other.conflicts(expected)
                && (!denial || !other.is_qualified() || expected.is_qualified())
        })
    }

    #[cfg(test)]
    fn find(&self, cause: &str, effect: &str) -> Option<(usize, &str)> {
        self.conflict(cause, effect, 0)
    }

    pub(super) fn conflict(
        &self,
        cause: &str,
        effect: &str,
        anchor: usize,
    ) -> Option<(usize, &str)> {
        self.scan(cause, effect, true, 1..=usize::MAX, anchor)
            .map(|s| (s.line, s.text.as_str()))
    }

    pub(super) fn supports(&self, cause: &str, effect: &str, start: usize, end: usize) -> bool {
        self.scan(cause, effect, false, start..=end, start)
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
        let joined = Assertions::index(&[
            "周报补录：1 号水泵水压下降导致停机保护触发，停机保护导致声光报警。",
        ]);
        assert!(joined.positive(pressure, stop) && joined.positive(stop, alarm));
        assert!(!joined.positive("2 号水泵触发停机保护", "2 号水泵停机保护触发声光报警"));
        let reverse = Assertions::index(&["停机保护并未导致水压下降。"]);
        assert!(!reverse.positive(stop, pressure) && reverse.find(stop, pressure).is_some());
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
