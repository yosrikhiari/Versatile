# Voice Eval Fixtures & Rubric (P0.5)

**Plan:** `planning/PLAN-WRITING-QUALITY-PROVENANCE-INSPECTABILITY-2026-11-29.md` (P0.5, Q6)  
**Date:** 2026-11-29  
**Status:** Design-spike artifact; no runtime eval harness yet.

## Purpose

Provide ethics-compliant fixtures and scoring artifacts for the future `VoiceEvalHarness`. These artifacts evaluate **voice fit and writing quality** for Versatile's writing workflows. They do **not** determine authorship, do **not** create leaderboards, and do **not** feed silent training.

## Ethics constraints (Q6, mandatory)

- **Fixtures:** synthetic, user-authored, or explicitly licensed only. No scraped copyrighted corpora, no real-user private content.
- **Human A/B spot checks:** opt-in only, blind, small sample, quality/voice-fit purpose only. Participants can stop at any time; no hidden scoring.
- **No authorship verdicts:** do not label output as "AI-written" or "human-written" as a product verdict.
- **No silent training:** eval data is not used for fine-tuning or prompt promotion without explicit review and a separate decision record.
- **No leaderboards:** scores are diagnostic, per-suite, and may be partial/unknown.

## Files

| File | Purpose |
|---|---|
| `fixtures.synthetic.jsonl` | Small synthetic fixture set. Each line is a JSON object with prompt, reference voice notes, and rubric targets. |
| `rubric.md` | Scoring rubric for voice fit, clarity, scene craft, constraint adherence, and safety/ethics. |
| `ab-checklist.md` | Blind A/B spot-check checklist for opt-in human reviewers. |
| `exclusion-rules.md` | Data/fixture exclusion rules and red lines. |

## Fixture schema (synthetic JSONL)

```json
{
  "id": "voice-synth-001",
  "suite": "voice-fit-v1",
  "license": "synthetic",
  "source": "created for Versatile P0.5",
  "prompt": "...",
  "voice_target": {
    "register": "close-third",
    "tone": "tense, restrained",
    "constraints": ["no modern slang", "show emotion through action"]
  },
  "reference_notes": "Synthetic reference; not from a copyrighted work.",
  "rubric_focus": ["voice_fit", "constraint_adherence", "scene_craft"],
  "disallowed_checks": ["authorship_verdict", "ai_detection_score"]
}
```

## Verification

- All fixtures are marked `license: "synthetic"` or explicitly licensed with source.
- Rubric has no authorship-detection criterion.
- A/B checklist requires opt-in, blind presentation, and small sample.
- Exclusion rules block real-user/private/copyright-unclear data.
