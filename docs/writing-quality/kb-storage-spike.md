# KB offline storage spike (P4.0)

**Date:** 2026-12-29
**Scope:** Validate Decision 5 (hybrid OPFS source blobs + Dexie chunks/embeddings) and record real browser measurements before KB lifecycle work. Measurements were run on the app origin (`http://localhost:5173`) with Playwright against Chromium and Microsoft Edge on the local Windows machine. Numbers below one run are directional spot checks, not a benchmark guarantee.

## Measurements

| Check | Chromium | Edge |
|---|---|---|
| Secure context / `navigator.storage.getDirectory` | true / available | true / available |
| OPFS write 1 MB text | 9 ms | 9 ms |
| OPFS read 1 MB text | 4 ms | 5 ms |
| `navigator.storage.estimate()` quota | ~3.22 GB | ~10.74 GB |
| Seed 1,000 chunks (~1.90 MB: text + 384-dim Float32 embeddings) into IndexedDB | 58 ms | 73 ms |
| Read back 1,000 chunks from IndexedDB | 26 ms | 79 ms |
| Worker API available | true | true |

Chunk shape measured: ~370 chars text plus one 384-dim `Float32Array` (1,536 bytes) per chunk. `documentChunker` already runs in a worker; `vectorIndexService` has a worker path with a keyed fallback.

## Decisions validated

1. **Source blobs prefer OPFS; IDB Blob is the fallback.** `src/services/knowledgeStorage.ts` writes `${root}/versatile-kb/${projectId}/${documentId}.txt` when OPFS is available and readable, otherwise stores a `Blob` on the non-indexed `researchDocuments.sourceBlob` field (with a `sourceText` compatibility copy in case a browser/IDB clone cannot read the Blob back). `researchDocuments.text` stays populated as the server-visible sync mirror (`sync-mapper.toApi` prefers text and falls back to sourceText); the OPFS/IDB blob is the preferred local source copy.

2. **Chunk text + embeddings stay in Dexie.** 1,000 chunks of text plus embeddings insert/read in well under 100 ms on this machine. Chunks are not placed in OPFS because retrieval reads them through IndexedDB caches/workers today.
3. **Soft limits stay actionable.**
   - Existing UI warns when an import exceeds **500,000 chars** and caps a single file at **100 MB**.
   - `researchDb` warns once per project above **1,500 chunks** (brute-force main-thread retrieval cost).
   - Quota failures (`QuotaExceededError` or "quota"/"full" messages) surface as failed KB jobs with an actionable message: remove or archive documents, or free browser storage, then retry.
4. **Browser constraints:** quota is origin- and device-dependent (measured ~3.2 GB vs ~10.7 GB on the same machine across browsers); private/restricted contexts may lack OPFS. The fallback path and `storageDiagnostics()` expose availability/estimate without making ingestion depend on OPFS.

## Fallback behavior verified

- When OPFS is unavailable or writing fails, ingestion stores an IDB `Blob` and records `storageBackend: 'idb'`; `readKnowledgeSource` resolves either backend.
- `reindexDocument` (legacy Research panel) and the KB job runtime read through the same adapter, so a source stored only in OPFS still re-chunks correctly.
- Archive/restore, job retry/cancel and quota-failure messaging are covered by `src/tests/unit/knowledgeBase.test.js`.
