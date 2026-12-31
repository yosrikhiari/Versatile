// See docs/database-schema-changelog.md for full per-version rationale.
export const SCHEMA_VERSIONS = [
  {
    // v11: Initial schema — 21 core tables (projects, characters, scenes, etc.)
    version: 11,
    stores: {
      projects: '++id, name, createdAt, updatedAt, genre, synopsis',
      manuscripts: '++id, projectId, content, wordCount, updatedAt',
      characters: '++id, projectId, name, role, goal, voice, notes, color',
      characterRelationships: '++id, projectId, fromCharacterId, toCharacterId, type, notes',
      locations: '++id, projectId, name, description, notes',
      plotThreads: '++id, projectId, title, status, notes',
      sparkHistory: '++id, projectId, type, prompt, blueprint, createdAt',
      annotations: '++id, projectId, paragraphIndex, type, original, suggestion, reason, status',
      snippets: '++id, projectId, word, count, lastSeen',
      dailyGoals: '++id, projectId, date, [projectId+date]',
      revisionComments:
        '++id, projectId, paragraphIndex, startOffset, endOffset, selectedText, comment, createdAt',
      storyElements: '++id, projectId, type, title, x, y, width, height, data',
      graphEdges:
        '++id, projectId, sourceId, sourceType, targetId, targetType, relationshipType, volumeId',
      groupEdges: '++id, projectId, sourceGroupId, targetGroupId, relationshipType',
      snapshots: '++id, projectId, chapterId, timestamp, label',
      volumes: '++id, projectId, title, description, color, chapterIds',
      volumeEntities:
        '++id, volumeId, entityType, entityId, isPrimary, assignedAt, &[volumeId+entityType+entityId]'
    }
  },
  {
    // v12: +portrait on characters
    version: 12,
    stores: {
      characters: '++id, projectId, name, role, goal, voice, notes, color, portrait'
    }
  },
  {
    // v13: Added sections + subsections (replaces chapters/scenes concept)
    version: 13,
    stores: {
      sections: '++id, projectId, title, summary, order, status, *tags, volumeId',
      subsections: '++id, projectId, sectionId, title, summary, order, content, *tags'
    }
  },
  {
    // v14: +sessionArchive, authorProfile, storyStateSnapshots
    version: 14,
    stores: {
      sessionArchive: '++id, projectId, timestamp, type, signal',
      authorProfile: '++id, projectId',
      storyStateSnapshots: '++id, projectId, timestamp'
    }
  },
  // v15: +lastEditedAt on characters, +storyDocuments table
  {
    version: 15,
    stores: {
      characters: '++id, projectId, name, role, goal, voice, notes, color, portrait, lastEditedAt',
      storyDocuments: '++id, projectId, docType, content, updatedAt'
    }
  },
  // v16: +generatedStories
  {
    version: 16,
    stores: {
      generatedStories: '++id, projectId, title, generatedAt, totalWords, qualityScore'
    }
  },
  // v17: +voiceProfiles
  {
    version: 17,
    stores: {
      voiceProfiles: '++id, projectId, createdAt, updatedAt'
    }
  },
  // v18: +[projectId+docType] on storyDocuments
  {
    version: 18,
    stores: {
      storyDocuments: '++id, projectId, docType, content, updatedAt, [projectId+docType]'
    }
  },
  // v19: +researchDocuments, researchChunks
  {
    version: 19,
    stores: {
      researchDocuments: '++id, projectId, fileName, fileType, importedAt',
      researchChunks: '++id, documentId, projectId, chunkIndex, embeddingStatus'
    }
  },
  // v20: No-op placeholder (re-index)
  {
    version: 20,
    stores: {}
  },
  // v21: +researchTags
  {
    version: 21,
    stores: {
      researchTags: '++id, name, projectId, [projectId+name]'
    }
  },
  // v22: +sync fields (apiId, syncStatus, lastSyncedAt) on 10 tables, +pendingDeletions
  {
    version: 22,
    stores: {
      projects:
        '++id, name, createdAt, updatedAt, genre, synopsis, apiId, syncStatus, lastSyncedAt',
      manuscripts:
        '++id, projectId, content, wordCount, updatedAt, apiId, syncStatus, lastSyncedAt',
      characters:
        '++id, projectId, name, role, goal, voice, notes, color, portrait, lastEditedAt, apiId, syncStatus, lastSyncedAt',
      characterRelationships:
        '++id, projectId, fromCharacterId, toCharacterId, type, notes, apiId, syncStatus, lastSyncedAt',
      locations: '++id, projectId, name, description, notes, apiId, syncStatus, lastSyncedAt',
      plotThreads: '++id, projectId, title, status, notes, apiId, syncStatus, lastSyncedAt',
      sections:
        '++id, projectId, title, summary, order, status, *tags, volumeId, apiId, syncStatus, lastSyncedAt',
      subsections:
        '++id, projectId, sectionId, title, summary, order, content, *tags, apiId, syncStatus, lastSyncedAt',
      volumes:
        '++id, projectId, title, description, color, chapterIds, apiId, syncStatus, lastSyncedAt',
      volumeEntities:
        '++id, volumeId, entityType, entityId, isPrimary, assignedAt, &[volumeId+entityType+entityId], apiId, syncStatus, lastSyncedAt',
      pendingDeletions: '++id, table, apiId, deletedAt'
    }
  },
  // v23: +embeddingCache
  {
    version: 23,
    stores: {
      embeddingCache: '&hash, createdAt'
    }
  },
  // v24: +sync fields on researchDocuments
  {
    version: 24,
    stores: {
      researchDocuments:
        '++id, projectId, fileName, fileType, importedAt, apiId, syncStatus, lastSyncedAt'
    }
  },
  // v25: No-op placeholder (re-index)
  {
    version: 25,
    stores: {}
  },
  // v26: +userId on projects, +users table
  {
    version: 26,
    stores: {
      projects:
        '++id, userId, name, createdAt, updatedAt, genre, synopsis, apiId, syncStatus, lastSyncedAt',
      users: '++id, passwordHash, displayName, createdAt, &username'
    }
  },
  // v27: +dialogueIndex
  {
    version: 27,
    stores: {
      dialogueIndex: '++id, projectId, paragraphIndex, speakerId, sectionId, [projectId+speakerId]'
    }
  },
  // v28: +storyShapeAnalysis
  {
    version: 28,
    stores: {
      storyShapeAnalysis:
        '++id, projectId, sceneId, version, analyzedAt, [projectId+sceneId], [projectId+version]'
    }
  },
  // v29: +chatSessions
  {
    version: 29,
    stores: {
      chatSessions: '++id, projectId, updatedAt'
    }
  },
  // v30: +genRuns
  {
    version: 30,
    stores: {
      genRuns: '++id, &projectId, updatedAt'
    }
  },
  // v31: +generationStatus/contentStatus/createdAt/updatedAt on chars/locs/threads/subsections
  {
    version: 31,
    stores: {
      characters:
        '++id, projectId, name, role, goal, voice, notes, color, portrait, lastEditedAt, generationStatus, apiId, syncStatus, lastSyncedAt',
      locations:
        '++id, projectId, name, description, notes, generationStatus, apiId, syncStatus, lastSyncedAt',
      plotThreads:
        '++id, projectId, title, status, notes, generationStatus, apiId, syncStatus, lastSyncedAt',
      subsections:
        '++id, projectId, sectionId, title, summary, order, content, *tags, contentStatus, apiId, syncStatus, lastSyncedAt'
    }
  },
  // v32: +projectBlurbs
  {
    version: 32,
    stores: {
      projectBlurbs: '++id, projectId, generatedAt'
    }
  },
  // v33: +evalResults
  {
    version: 33,
    stores: {
      evalResults: '++id, projectId, sceneId, timestamp, evalType, score'
    }
  },
  // v34: +branches table, +branchId + [projectId+branchId] on sections/subsections
  {
    version: 34,
    stores: {
      branches: '++id, projectId, name, sourceBranchId, createdAt, updatedAt',
      sections:
        '++id, projectId, title, summary, order, status, *tags, volumeId, branchId, [projectId+branchId], apiId, syncStatus, lastSyncedAt',
      subsections:
        '++id, projectId, sectionId, title, summary, order, content, *tags, contentStatus, branchId, [projectId+branchId], apiId, syncStatus, lastSyncedAt'
    }
  },
  // v35: +description, status on branches (re-declares sections/subsections unchanged)
  {
    version: 35,
    stores: {
      branches: '++id, projectId, name, sourceBranchId, description, status, createdAt, updatedAt',
      sections:
        '++id, projectId, title, summary, order, status, *tags, volumeId, branchId, [projectId+branchId], apiId, syncStatus, lastSyncedAt',
      subsections:
        '++id, projectId, sectionId, title, summary, order, content, *tags, contentStatus, branchId, [projectId+branchId], apiId, syncStatus, lastSyncedAt'
    }
  },
  // v36: Normalized graph tables — graphNodePositions, graphGroupsV2, graphNodeParents.
  {
    version: 36,
    stores: {
      graphNodePositions: '[projectId+nodeId], projectId, nodeId, nodeType, x, y',
      graphGroupsV2: '&id, projectId, name, color, x, y, width, height, groupOrder',
      graphNodeParents: '[projectId+nodeId], projectId, nodeId, nodeType, groupId'
    }
  },
  // v37: Compound indexes on query hotspots — evalResults, optimizationSessions, sparkHistory
  {
    version: 37,
    stores: {
      evalResults:
        '++id, projectId, sceneId, timestamp, evalType, score, [projectId+sceneId], [projectId+evalType], [projectId+sceneId+evalType]',
      optimizationSessions: '++id, projectId, sceneId, timestamp, [projectId+sceneId]',
      snapshots: '++id, projectId, chapterId, timestamp, label, [projectId+chapterId]',
      sparkHistory: '++id, projectId, type, prompt, blueprint, createdAt, [projectId+type]'
    }
  },
  // v38: +aiResponseCache
  {
    version: 38,
    stores: {
      aiResponseCache: '&hash, createdAt, [provider+model+temperature+feature]'
    }
  },
  // v39: +graphNodeInstances, drops nodePositions
  {
    version: 39,
    stores: {
      graphNodeInstances: '[projectId+nodeId], projectId, nodeId'
    }
  },
  // v40: +syncStatus, lastSyncedAt on researchChunks
  {
    version: 40,
    stores: {
      researchChunks:
        '++id, documentId, projectId, chunkIndex, embeddingStatus, syncStatus, lastSyncedAt'
    }
  },
  // v41: +syncStatus, lastSyncedAt on researchTags (was missing from v22 sync expansion)
  {
    version: 41,
    stores: {
      researchTags: '++id, name, projectId, [projectId+name], syncStatus, lastSyncedAt'
    }
  },
  // v42: +syncStatus, lastSyncedAt on branches (was missing from v34/v35)
  {
    version: 42,
    stores: {
      branches:
        '++id, projectId, name, sourceBranchId, description, status, createdAt, updatedAt, syncStatus, lastSyncedAt'
    }
  },
  // v43: +evalPreferences for pairwise draft ranking
  {
    version: 43,
    stores: {
      evalPreferences: '++id, winnerId, loserId, sceneId, timestamp, projectId, [projectId+sceneId]'
    }
  },
  /**
   * v44: +sceneDigests — the derived-artifact layer.
   *
   * Whole-manuscript analysis currently re-reads raw prose every time: the beta
   * reader runs one sequential LLM call per scene to build a fact ledger, which
   * on a 300-chapter manuscript is hours, and then concatenates the entire
   * ledger into a single prompt. A digest computed ONCE per scene, at commit
   * time, from data the writer already produced turns every O(n) pass into
   * O(dirty).
   *
   * `contentHash` is the invalidation key — a scene whose prose has not changed
   * does not need recomputing. `[projectId+subsectionId]` is unique: one live
   * digest per scene, replaced rather than accumulated.
   */
  {
    version: 44,
    stores: {
      sceneDigests:
        '++id, projectId, subsectionId, contentHash, updatedAt, &[projectId+subsectionId]'
    }
  },
  /**
   * v45: +chapterDigests, volumeDigests, entityStates — hierarchical rollup and
   * entity-state timeline for contradiction candidate generation.
   *
   * Phase 2 of the offline-first architecture: instead of a flat O(n²) scan
   * over all scenes, we now have:
   * - scene digest → chapter digest → volume digest → book digest hierarchy
   * - entityStates table keyed by entity ID for O(n·k) candidate filtering
   * - deterministic contradiction rules that run before any LLM call
   */
  {
    version: 45,
    stores: {
      chapterDigests:
        '++id, projectId, chapterNumber, volumeId, contentHash, updatedAt, &[projectId+chapterNumber]',
      volumeDigests: '++id, projectId, volumeId, contentHash, updatedAt, &[projectId+volumeId]',
      entityStates:
        '++id, projectId, entityType, entityId, sceneId, stateHash, updatedAt, &[projectId+entityType+entityId+sceneId]'
    }
  },
  /**
   * v46: +analysisQueue — persistent idle-priority work queue for analysis tasks.
   *
   * Phase 3 of the offline-first architecture: the digest layer and hierarchy
   * exist, but the backfill still runs in-memory and loses progress on tab close.
   * This queue persists work items so analysis can resume after tab close/crash,
   * surfaces progress, and runs at idle priority via `awaitForegroundIdle`.
   *
   * Each queue item represents a unit of work (e.g., "build scene digest for X").
   * Items are processed at idle priority and can be resumed after crash/close.
   */
  {
    version: 46,
    stores: {
      analysisQueue:
        '++id, projectId, taskType, payload, status, createdAt, updatedAt, [projectId+status]'
    }
  },
  /**
   * v47: the story's time axis.
   *
   * Two problems, one shape. `entityStates` (v45) was declared with a four-part
   * compound index and no way to ask the only question the write path needs —
   * "what rows belong to this scene" — so `getEntityStatesForScene` queried an
   * unreachable key and always returned nothing; `[projectId+sceneId]` is what
   * makes replace-per-scene possible. `[projectId+chapterNumber]` is what makes
   * a chapter slice cheap rather than a full-table scan on every prompt build.
   *
   * `graphEdges` gains a validity window. Until now an edge was an eternal
   * assertion: the dedupe key was the endpoint pair alone, so the FIRST run to
   * claim a pair owned it forever and a later reversal — allies in chapter 1,
   * enemies in chapter 30 — was silently dropped as a duplicate. With
   * `validFromChapter`/`validUntilChapter` the reversal is representable, and
   * `runId` records which generation asserted it, so a bad run can be identified
   * instead of being permanently fused into the graph.
   *
   * Existing edges have no window, which reads as "always true" — the previous
   * behaviour exactly, so nothing already in the graph changes meaning.
   */
  {
    version: 47,
    stores: {
      entityStates:
        '++id, projectId, entityType, entityId, sceneId, stateHash, updatedAt, ' +
        '&[projectId+entityType+entityId+sceneId], [projectId+sceneId], [projectId+chapterNumber], [projectId+entityType+entityId]',
      graphEdges:
        '++id, projectId, sourceId, sourceType, targetId, targetType, relationshipType, volumeId, ' +
        'validFromChapter, validUntilChapter, runId, [projectId+validFromChapter]'
    }
  },
  /**
   * v48: time-ordered compound indexes on the three append-only history tables.
   *
   * Every autosave appended to all three and then read each one back in full
   * (`where('projectId').toArray()` → sort in JS → take one). The cost per save
   * grew with the number of saves ever made. With `[projectId+timestamp]` (and
   * the chapter-scoped variant for snapshots) "latest N" is a reverse cursor
   * that stops after N rows, and the writers can cap history cheaply.
   */
  {
    version: 48,
    stores: {
      snapshots:
        '++id, projectId, chapterId, timestamp, label, [projectId+chapterId], [projectId+chapterId+timestamp]',
      storyStateSnapshots: '++id, projectId, timestamp, [projectId+timestamp]',
      sessionArchive: '++id, projectId, timestamp, type, signal, [projectId+timestamp]'
    }
  },
  /**
   * v49: Properties & scene-metadata backbone (Obsidian Properties / Longform
   * analog — `planning/OBSIDIAN-INSPIRED-ROADMAP.md` Phase 1).
   *
   * Entities gain an open `metadata` JSON column (unindexed, typed custom
   * fields) plus a `*tags` multi-entry index so any entity is queryable and
   * filterable. Sections and subsections gain editable scene-context columns
   * (`pov` / `location` / `*charactersPresent`) that are the SINGLE WRITE
   * TARGET for scene POV and cast — the derived digest layer (`sceneDigests`,
   * `entityStates`) reads these back and never overwrites a manual edit.
   * Subsections also gain `wordCount`; sections have no prose of their own,
   * so their count is aggregated from subsections on read.
   *
   * This was built as v48 on 2026-08-19 and lost uncommitted; the perf pass
   * took v48 on 2026-09-14, so the rebuild lands here as v49.
   */
  {
    version: 49,
    stores: {
      characters:
        '++id, projectId, name, role, goal, voice, notes, color, portrait, lastEditedAt, generationStatus, apiId, syncStatus, lastSyncedAt, metadata, *tags',
      locations:
        '++id, projectId, name, description, notes, generationStatus, apiId, syncStatus, lastSyncedAt, metadata, *tags',
      plotThreads:
        '++id, projectId, title, status, notes, generationStatus, apiId, syncStatus, lastSyncedAt, metadata, *tags',
      sections:
        '++id, projectId, title, summary, order, status, *tags, volumeId, branchId, [projectId+branchId], apiId, syncStatus, lastSyncedAt, pov, location, *charactersPresent',
      subsections:
        '++id, projectId, sectionId, title, summary, order, content, *tags, contentStatus, branchId, [projectId+branchId], apiId, syncStatus, lastSyncedAt, pov, location, *charactersPresent, wordCount'
    }
  },
  /**
   * v50: `apiId` index on `branches`. The v22 sync expansion indexed `apiId`
   * on every synced table; branches arrived later (v34) and got `syncStatus`
   * in v42 but never `apiId`, so the `where('apiId')` lookup that resolves a
   * fork's `sourceBranchId` on pull threw `KeyPath apiId … is not indexed`.
   */
  {
    version: 50,
    stores: {
      branches:
        '++id, projectId, name, sourceBranchId, description, status, createdAt, updatedAt, syncStatus, lastSyncedAt, apiId'
    }
  },
  /**
   * v51: `contentVectors` — embeddings of the story's own content (bible
   * entities and scenes) for Related / Lookup (roadmap Phase 3). Mirrors the
   * `researchChunks` shape so the same worker index serves both. `model` and
   * `dim` are mandatory on every row: a query embedded with a different model
   * must fail loud (warn + brute-force), never silently drop rows.
   */
  {
    version: 51,
    stores: {
      contentVectors:
        '++id, projectId, kind, refId, model, dim, embeddingStatus, updatedAt, &[projectId+kind+refId]'
    }
  },
  /**
   * v52: data fix, no store change. Generated chapters used to carry a copy of
   * their scenes' HTML (joined with `<hr>`) plus the scene word sum, so every
   * counter reported them at twice their length. The copy is no longer written;
   * this clears it where it exists (only when the body equals the join exactly,
   * so a hand-edited chapter body is never touched).
   */
  { version: 52, stores: {} },
  /**
   * v53: data fix, no store change. While v52's double count was live, the
   * daily-goal rows recorded the doubled manuscript total (#30). For a project
   * the generator wrote into (a `generated` chapter whose prose is in its
   * scenes), rows above the manuscript's real size are brought down to it.
   */
  { version: 53, stores: {} },
  /**
   * v54: the LangGraph writing orchestrator (composables/generation/writing/
   * graphStrategy.ts). `graphCheckpoints` holds one row per run thread: the
   * checkpointer's serialized storage and pending writes, so a killed run
   * resumes at its last completed superstep. `agentDecisions` is the Editor
   * agent's decision log — one row per superstep: the state summary it saw,
   * the action it chose, whether that action was legal and executed, and
   * whether the workflow default had to stand in. Both are per project;
   * neither is synced.
   */
  {
    version: 54,
    stores: {
      graphCheckpoints: 'threadId, projectId, updatedAt',
      agentDecisions: '++id, projectId, runId, ts, [projectId+ts], [runId+ts]'
    }
  },
  /**
   * v55: story knowledge per branch (WHATIF-AND-IMPORT-PLAN.md, decision 9).
   * A what-if branch copies the book, so its chapter 5 would have overwritten
   * main's chapter-5 rollup under the old unique `[projectId+chapterNumber]`.
   * Chapter and volume digests gain `branchId`; the unique key becomes
   * `[projectId+branchId+chapterNumber]` / `[projectId+branchId+volumeId]`, and
   * the old compound index stays, non-unique, for the per-chapter lookups.
   */
  {
    version: 55,
    stores: {
      chapterDigests:
        '++id, projectId, branchId, chapterNumber, volumeId, contentHash, updatedAt, [projectId+chapterNumber], &[projectId+branchId+chapterNumber]',
      volumeDigests:
        '++id, projectId, branchId, volumeId, contentHash, updatedAt, [projectId+volumeId], &[projectId+branchId+volumeId]'
    }
  },
  // v56 (2026-10-11): local scene labels for the P0-A human-reference set —
  // overall pass/revise/rewrite plus per-dimension marks, scores and notes.
  // New table only; no backfill.
  {
    version: 56,
    stores: {
      sceneLabels: '++id, storyId, reviewerName, overallLabel, createdAt, [storyId+reviewerName]'
    }
  },
  // v57 (2026-11-05): stable scene identity for labels. sceneId (local
  // subsection/scene id) is preferred over sceneTitle when present; title
  // remains for display and backward-compatible matching. No backfill.
  {
    version: 57,
    stores: {
      sceneLabels:
        '++id, storyId, sceneId, reviewerName, overallLabel, createdAt, [storyId+reviewerName]'
    }
  },
  // v58 (2026-11-06): local human-review study workspace for the frozen
  // 12-scene pilot. Studies hold the imported pack; sessions separate raters
  // and passes; responses are one row per session+scene. These tables are
  // deliberately local-only and are not part of the sync payload.
  {
    version: 58,
    stores: {
      humanReviewStudies: '++id, studyId, rubricVersion, packHash, importedAt, &[studyId+packHash]',
      humanReviewSessions:
        '++id, studyId, packHash, raterId, passLabel, status, startedAt, updatedAt, [studyId+packHash+raterId+passLabel]',
      humanReviewResponses:
        '++id, sessionId, sceneId, overall, createdAt, updatedAt, &[sessionId+sceneId]'
    }
  },
  // v59 (2026-11-08): local project cover images (Open Library–inspired
  // project metadata/cover). One cover per project; stores image blob/data
  // locally. Deliberately NOT in SYNC_ENTITIES — local-only to avoid blob
  // sync size/contract risk (projects table is synced).
  {
    version: 59,
    stores: {
      projectCovers: '++id, &projectId, updatedAt'
    }
  },
  // v60 (2026-11-08): compiled-output "edition" records (Open Library–inspired).
  // Stores metadata for each export/compile (format, workflow, stats, filename)
  // — no file blob. Deliberately NOT in SYNC_ENTITIES (local-only).
  {
    version: 60,
    stores: {
      compileEditions: '++id, projectId, createdAt, [projectId+createdAt]'
    }
  },
  // v61 (2026-11-29): append-only generation call ledger (local-only).
  // Authoritative record of AI calls/runs for usage, pause/resume diagnostics,
  // and provenance. Deliberately NOT in SYNC_ENTITIES until a privacy/sync
  // contract is designed. Records are append-only by API convention.
  {
    version: 61,
    stores: {
      generationCallLedger:
        '++id, projectId, runId, checkpointId, chapterId, sceneId, step, provider, model, feature, phase, status, timestamp, [projectId+timestamp], [projectId+runId], [runId+timestamp]'
    }
  },
  // v62 (2026-12-04): writing rule packs, rules, and voice examples (local-only).
  // P2.1: normalized style/voice rule storage for the Writing Quality plan.
  // Scoped (global/project/style_asset), versioned, provenance-bearing; no sync.
  {
    version: 62,
    stores: {
      writingRulePacks:
        '++id, projectId, styleAssetId, scope, enabled, precedence, updatedAt, [projectId+scope], [projectId+enabled]',
      writingRules:
        '++id, packId, key, kind, mode, severity, enabled, updatedAt, [packId+enabled], [packId+key]',
      voiceExamples:
        '++id, packId, projectId, styleAssetId, scope, enabled, updatedAt, [projectId+scope], [projectId+enabled], [packId+enabled]'
    }
  },
  // v63 (2026-12-22): durable voice-eval records (local-only, P2.7).
  // Stores reproducible operator records: fixtures, revisions, model/settings,
  // outputs, deterministic findings and optional de-identified human judgments.
  // Deliberately NOT in SYNC_ENTITIES (local diagnostic data; no authorship scores).
  {
    version: 63,
    stores: {
      voiceEvalRecords: 'id, projectId, createdAt, kind, suite, [projectId+createdAt]'
    }
  },
  // v64 (2026-12-29): analysis evidence runs/findings and promote drafts
  // (local-only, P3). Findings keep explicit evidenceStatus + provenance refs;
  // promote drafts are reviewed before any canonical write. Not synced.
  {
    version: 64,
    stores: {
      analysisRuns: '++id, projectId, runId, kind, status, createdAt, [projectId+createdAt]',
      analysisFindings:
        '++id, projectId, runId, kind, evidenceStatus, createdAt, updatedAt, [projectId+evidenceStatus], [projectId+runId], [projectId+createdAt]',
      promoteDrafts:
        'draftId, projectId, applyKey, targetKind, status, createdAt, updatedAt, [projectId+status], [projectId+applyKey]'
    }
  },
  // v65 (2026-12-29): KB ingestion/index jobs and explicitly persisted
  // retrieval traces (local-only, P4). Document lifecycle fields live on
  // researchDocuments; source blobs use OPFS when available with an IDB
  // fallback. Traces never persist chunk text by default. Not synced.
  {
    version: 65,
    stores: {
      knowledgeJobs:
        '++id, projectId, documentId, kind, status, createdAt, updatedAt, [projectId+status], [projectId+documentId]',
      retrievalTraces: '++id, projectId, query, createdAt, [projectId+createdAt]'
    }
  },
  // v66 (2026-12-29): add [projectId+createdAt] to knowledgeJobs so job history
  // reads newest-first through an index cursor instead of toArray()+sort.
  {
    version: 66,
    stores: {
      knowledgeJobs:
        '++id, projectId, documentId, kind, status, createdAt, updatedAt, [projectId+status], [projectId+documentId], [projectId+createdAt]'
    }
  },
  // v67 (2026-12-29): local-only PDF layout metadata for research/KB documents
  // (layout-aware chunking). One row per document keyed by documentId; stores
  // the compact block list (text offsets + page + role + section hint) and
  // parser heuristics metadata. Chunk provenance stays local; deliberately NOT
  // in SYNC_ENTITIES.
  {
    version: 67,
    stores: {
      researchDocumentLayouts: 'documentId, projectId, createdAt, [projectId+createdAt]'
    }
  }
]
