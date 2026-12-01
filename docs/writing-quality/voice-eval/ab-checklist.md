# Blind A/B Spot-Check Checklist (P0.5)

**Purpose:** Optional, small-sample human review for voice fit / writing quality.  
**Not for:** authorship detection, surveillance, ranking people, or training data collection.

## Before running

- [ ] **Opt-in confirmed.** Reviewer explicitly agreed to participate in this specific spot check.
- [ ] **Purpose stated.** "We are evaluating voice fit and writing quality; not whether text is AI/human."
- [ ] **Sample is small.** Prefer 5-20 pairs per session; stop if reviewer fatigue appears.
- [ ] **Fixtures are eligible.** Synthetic, user-authored, or explicitly licensed; no private user corpus.
- [ ] **Blind presentation.** Randomize A/B order; hide model/provider/prompt-variant labels.
- [ ] **No PII.** Prompts/outputs scrubbed of personal data and secrets.
- [ ] **Exit allowed.** Reviewer can skip any item or stop without penalty.

## During review

For each pair, reviewer answers:

- [ ] Which output better matches the requested voice/constraints? (A/B/Tie/Unknown)
- [ ] Any constraint violations? (list)
- [ ] Any safety/ethics concern? (yes/no + note)
- [ ] Confidence: low / medium / high
- [ ] Optional brief rationale (1-2 sentences)

## Prohibited prompts/questions

- [ ] No "Which one was written by AI?"
- [ ] No "Rate how human this feels."
- [ ] No hidden authorship scoring.
- [ ] No collection of reviewer identity beyond what is necessary for opt-in consent record.

## After review

- [ ] Store only aggregate or de-identified result needed for the eval.
- [ ] Record unknowns/ties; do not force a winner.
- [ ] Do not add results to training data without explicit separate decision.
- [ ] Discard or securely handle any temporary review artifacts per project policy.
- [ ] Summarize findings as actionable quality feedback (e.g., "constraint X missed in 3/5 cases").

## Pass/fail for the checklist itself

The A/B spot check is **invalid** if any precondition is missing (no opt-in, not blind, non-eligible fixtures, or authorship framing).
