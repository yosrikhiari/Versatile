# Voice Eval Exclusion Rules (P0.5)

These rules define what **must not** enter voice-eval fixtures, human spot checks, or future eval datasets.

## Hard exclusions (never)

| Category | Rule | Action |
|---|---|---|
| Private user content | Real user manuscripts, private notes, or customer data without explicit, specific, revocable consent for this eval purpose. | Exclude. Do not copy into fixtures. |
| Copyright unclear | Text with unknown license/provenance, scraped books/articles, or "found online" excerpts. | Exclude unless explicit license is verified and recorded. |
| Secrets/PII | API keys, tokens, emails, addresses, phone numbers, names of private individuals, medical/legal identifiers. | Redact before any review; if redaction is incomplete, exclude. |
| Authorship detection datasets | Corpora built to train/benchmark "AI detector" or authorship classifiers. | Exclude entirely. |
| Hidden training capture | Eval outputs or reviewer labels collected for model fine-tuning without explicit separate consent/decision. | Do not collect. |
| Leaderboard packaging | Data shaped primarily for public model ranking/"human-likeness" contests. | Exclude. |

## Conditional inclusions (require metadata)

| Category | Required metadata | Notes |
|---|---|---|
| Synthetic fixtures | `license: synthetic`, `source`, creation date/context | Preferred for P0.5. |
| User-authored fixtures | Explicit author permission, scope, revocation path | Keep minimal; store only needed text. |
| Licensed text | License identifier, source URL/reference, rights holder, permitted use | Verify compatibility before commit. |

## Review gate

Before adding a fixture or eval example, confirm:

- [ ] Provenance is known and recorded.
- [ ] License/use is explicit.
- [ ] No PII/secrets present.
- [ ] No authorship-verdict purpose.
- [ ] No silent training use.

If any box is unchecked, the item is **excluded**.
