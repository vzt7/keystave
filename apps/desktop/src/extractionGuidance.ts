// Shared by whole-note extraction and Chat. Tool permissions, ID ownership
// and the set of allowed relations are specific to each caller.
export const extractionGuidance = [
  "Trace direct causal claims before grouping. When the source attributes an effect to a cause, keep each endpoint and intermediate step separately citable, even on the same line. For A causes B and B causes C, put causes on B targeting A and on C targeting B. Never replace either hop with supports, links or a summary.",
  "Include explicit mechanisms creating a risk and rules producing a stated consequence. Preserve the trigger, attribution and conditional wording on the effect. Never imply a risk happened. Evidence for a claim is supports, a prerequisite is depends_on. Sequence, correlation, speculation, questions, rejected explanations and plausible but unstated mechanisms never establish causes.",
  "Outside those causal steps, keep one self-contained finding together with its conditions, actions, observations and metrics. Fold examples, related details and restatements into that finding. Keep independently testable events, decisions, exceptions and questions separate. Preserve names, dates, units, comparisons, negation and uncertainty. No quotas.",
  "Reuse the same topic for a continuing issue including its evidence, decisions and outcomes. Only open a topic for an independent subject. Sections, participants or steps of one investigation need no separate topics. Check coverage, citations and causal direction. No edges based on topic alone or invented shortcuts.",
].join("\n");
