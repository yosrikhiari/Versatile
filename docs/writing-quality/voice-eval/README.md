# Voice Eval Fixtures & Rubric (P0.5)

**Original plan:** `planning/Done/PLAN-WRITING-QUALITY-PROVENANCE-INSPECTABILITY-2026-11-29.md` (P0.5, Q6)

**Date:** 2026-11-29 (operator entry point and durable records added 2026-12-22)

**Status:** Fixture and rubric design complete; P2.7 reproducible voice-eval records implemented. The harness creates records with fixtures, prompt/rule revisions, model/settings, outputs, deterministic findings, unknowns and optional de-identified human judgments. Records are stored locally in Dexie `voiceEvalRecords` (v63, local-only) or exported as JSON/Markdown via the operator CLI.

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

## Reproducible records and operator entry point (P2.7)

Code: `src/services/voiceEvalHarness.ts` (pure `runVoiceEval`), `src/services/voiceEvalOperator.ts` (fixture loader, operator run builder, validation, read-back/export), `src/services/voiceEvalStore.ts` (Dexie v63 local-only `voiceEvalRecords`), and `tools/voice-eval/run.mjs`.

```bash
# Run deterministic eval over fixtures + draft outputs and save a record
npm run voice-eval -- run \
  --fixtures docs/writing-quality/voice-eval/fixtures.synthetic.jsonl \
  --drafts path/to/drafts.json --rules path/to/rules.json \
  --provider ollama --model qwen3:8b --out reports/voice-eval/record.json

# Reopen a saved record (summary; add --json for canonical JSON)
npm run voice-eval -- open reports/voice-eval/record.json

# Export a read-back record as JSON or Markdown
npm run voice-eval -- export reports/voice-eval/record.json --format md

# Optional human labels: opt-in + de-identified file only
# { "optIn": true, "deidentified": true, "manualLabels": { "sample-id": "better" } }
```

- **Drafts file:** JSON array (or `{ "drafts": [...] }`) of `{ fixtureId, condition?, label?, text, provider?, model?, settings? }`. Each `fixtureId` must exist in the loaded fixtures.
- **Rules file:** `{ packs, rules, examples? }` using the P2.1 rule-pack shape; pass `--rules` to produce deterministic findings. Without rules, findings are empty and the record says so.
- **Record fields:** `fixtures`, `revisions` (`fixtureRevision`, `promptRevision`, `ruleRevision`, `rubricVersion`; `null` when not supplied), `modelSettings` (`provider`, `model`, `settings`; `null` when unknown), `outputs` (full text + deterministic hash + word count), `samples` (deterministic/advisory/unknown finding keys), `summary`, optional `manualLabels`/`humanJudgments`, and `unknowns` listing missing metadata/unrun advisory judges.
- **No authorship scoring or quality gate:** validation rejects forbidden verdict keys; exported Markdown states the diagnostic-only scope. Ties/unknowns are preserved and never forced to a winner.
- **Unknowns remain unknown:** missing model/provider, settings, revisions and unrun LLM-judge rules are recorded as `null`/`unknowns`, not fabricated zeroes or guessed values.
