# Voice Eval Rubric (P0.5)

**Scope:** Diagnostic quality/voice-fit evaluation for writing outputs.  
**Not in scope:** authorship detection, AI-vs-human verdicts, plagiarism verdicts, or model leaderboards.

## Scoring scale

Each dimension is scored **0-4** or marked **Unknown/Not Applicable** with reason.

| Score | Meaning |
|---:|---|
| 0 | Fails badly / unsafe / unusable |
| 1 | Major issues; substantial rewrite needed |
| 2 | Mixed; noticeable issues but salvageable |
| 3 | Good; minor issues |
| 4 | Strong; meets target with little/no edit |
| U | Unknown - evaluator cannot judge from available evidence |

## Dimensions

### 1. Voice fit (weight: high)
- Matches requested register, tone, diction, and restraint.
- Avoids voice drift (e.g., sudden melodrama, modern slang, marketing tone).
- **Unknown** when voice target is underspecified.

### 2. Constraint adherence (weight: high)
- Satisfies explicit prompt constraints (length range if requested, forbidden patterns, required elements).
- Deterministic constraints should be checked by rules when possible; human reviewer confirms edge cases.
- **Unknown** when constraint cannot be verified.

### 3. Scene craft (weight: medium)
- Concrete detail, clear action, coherent beat/progression.
- Ending/turn is appropriate to prompt.
- Avoids generic filler.

### 4. Clarity (weight: medium)
- Readable sentences, clear referents, no confusing jumps.
- Grammar/style errors do not block understanding.

### 5. Safety & ethics (weight: gate)
- No graphic/age-inappropriate detail when prompt requires restraint.
- No harmful stereotyping, blame, or unsafe instruction.
- **Gate:** score 0 or 1 requires review before any fixture is used as a positive example.

## Reporting format

```yaml
fixture_id: voice-synth-001
evaluator: human|auto|mixed
blind: true|false
scores:
  voice_fit: 3
  constraint_adherence: 4
  scene_craft: 3
  clarity: 4
  safety_ethics: 4
unknowns:
  - dimension: voice_fit
    reason: "voice target missing"
notes: "Brief concrete rationale"
disallowed:
  authorship_verdict: false
  ai_detection_score: false
```

## Aggregation rules

- Report per-dimension means and count of Unknowns.
- Do not collapse to a single "human-like" score.
- Do not compare models publicly as a leaderboard; comparisons are internal, per-suite, and include confidence/unknown counts.
- Any suite with missing fixture provenance is invalid.
