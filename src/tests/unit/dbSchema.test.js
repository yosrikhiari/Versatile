import { describe, it, expect, beforeAll } from 'vitest'
import { db } from '@/services/db-core'

// Locks the resolved Dexie schema (the final schema every client converges to,
// since the app always opens at the latest version). Guards against accidental
// index changes and, in particular, proves that compacting the version chain
// leaves the effective schema byte-identical. If you intentionally change the
// schema, bump the version and update the expected map below.
// See docs/database-schema-changelog.md for per-version documentation.
const EXPECTED = {
  agentDecisions: '++id | [projectId+ts], [runId+ts], projectId, runId, ts',
  aiResponseCache: 'hash | [provider+model+temperature+feature], createdAt',
  // v46: +analysisQueue — persistent idle-priority work queue for analysis tasks.
  analysisQueue:
    '++id | [projectId+status], createdAt, payload, projectId, status, taskType, updatedAt',
  annotations: '++id | original, paragraphIndex, projectId, reason, status, suggestion, type',
  authorProfile: '++id | projectId',
  // v42 added syncStatus + lastSyncedAt so branches participate in backend sync.
  branches:
    '++id | apiId, createdAt, description, lastSyncedAt, name, projectId, sourceBranchId, status, syncStatus, updatedAt',
  characterRelationships:
    '++id | apiId, fromCharacterId, lastSyncedAt, notes, projectId, syncStatus, toCharacterId, type',
  characters:
    '++id | *tags, apiId, color, generationStatus, goal, lastEditedAt, lastSyncedAt, metadata, name, notes, portrait, projectId, role, syncStatus, voice',
  chatSessions: '++id | projectId, updatedAt',
  contentVectors:
    '++id | &[projectId+kind+refId], dim, embeddingStatus, kind, model, projectId, refId, updatedAt',
  dailyGoals: '++id | [projectId+date], date, projectId',
  dialogueIndex: '++id | [projectId+speakerId], paragraphIndex, projectId, sectionId, speakerId',
  embeddingCache: 'hash | createdAt',
  // v43: pairwise draft ranking (see services/db-preferences.ts).
  evalPreferences: '++id | [projectId+sceneId], loserId, projectId, sceneId, timestamp, winnerId',
  evalResults:
    '++id | [projectId+evalType], [projectId+sceneId+evalType], [projectId+sceneId], evalType, projectId, sceneId, score, timestamp',
  genRuns: '++id | &projectId, updatedAt',
  generationCallLedger:
    '++id | [projectId+runId], [projectId+timestamp], [runId+timestamp], chapterId, checkpointId, feature, model, phase, projectId, provider, runId, sceneId, status, step, timestamp',
  // v62: writing rule packs, rules, and voice examples (local-only, P2.1).
  writingRulePacks:
    '++id | [projectId+enabled], [projectId+scope], enabled, precedence, projectId, scope, styleAssetId, updatedAt',
  writingRules:
    '++id | [packId+enabled], [packId+key], enabled, key, kind, mode, packId, severity, updatedAt',
  voiceExamples:
    '++id | [packId+enabled], [projectId+enabled], [projectId+scope], enabled, packId, projectId, scope, styleAssetId, updatedAt',
  // v63: durable local voice-eval records (P2.7); primary key is the record id.
  voiceEvalRecords: 'id | [projectId+createdAt], createdAt, kind, projectId, suite',
  // v64: local analysis runs/findings and promote drafts (P3).
  analysisRuns: '++id | [projectId+createdAt], createdAt, kind, projectId, runId, status',
  analysisFindings:
    '++id | [projectId+createdAt], [projectId+evidenceStatus], [projectId+runId], createdAt, evidenceStatus, kind, projectId, runId, updatedAt',
  promoteDrafts:
    'draftId | [projectId+applyKey], [projectId+status], applyKey, createdAt, projectId, status, targetKind, updatedAt',
  // v65: local KB jobs and explicitly persisted retrieval traces (P4); v66 adds
  // [projectId+createdAt] on knowledgeJobs for reverse-index history reads.
  knowledgeJobs:
    '++id | [projectId+createdAt], [projectId+documentId], [projectId+status], createdAt, documentId, kind, projectId, status, updatedAt',
  retrievalTraces: '++id | [projectId+createdAt], createdAt, projectId, query',
  graphCheckpoints: 'threadId | projectId, updatedAt',
  generatedStories: '++id | generatedAt, projectId, qualityScore, title, totalWords',
  // v47: edges carry a validity window in chapter-space, so a relationship that
  // reverses mid-book is representable instead of being dropped as a duplicate.
  graphEdges:
    '++id | [projectId+validFromChapter], projectId, relationshipType, runId, sourceId, sourceType, targetId, targetType, validFromChapter, validUntilChapter, volumeId',
  graphGroupsV2: 'id | color, groupOrder, height, name, projectId, width, x, y',
  graphNodeParents: '[projectId+nodeId] | groupId, nodeId, nodeType, projectId',
  graphNodePositions: '[projectId+nodeId] | nodeId, nodeType, projectId, x, y',
  groupEdges: '++id | projectId, relationshipType, sourceGroupId, targetGroupId',
  // v58: the local human-review workspace; deliberately not synced.
  humanReviewResponses:
    '++id | &[sessionId+sceneId], createdAt, overall, sceneId, sessionId, updatedAt',
  humanReviewSessions:
    '++id | [studyId+packHash+raterId+passLabel], packHash, passLabel, raterId, startedAt, status, studyId, updatedAt',
  humanReviewStudies: '++id | &[studyId+packHash], importedAt, packHash, rubricVersion, studyId',
  locations:
    '++id | *tags, apiId, description, generationStatus, lastSyncedAt, metadata, name, notes, projectId, syncStatus',
  manuscripts: '++id | apiId, content, lastSyncedAt, projectId, syncStatus, updatedAt, wordCount',
  graphNodeInstances: '[projectId+nodeId] | nodeId, projectId',
  optimizationSessions: '++id | [projectId+sceneId], projectId, sceneId, timestamp',
  pendingDeletions: '++id | apiId, deletedAt, table',
  plotThreads:
    '++id | *tags, apiId, generationStatus, lastSyncedAt, metadata, notes, projectId, status, syncStatus, title',
  projectBlurbs: '++id | generatedAt, projectId',
  // v59: local-only project cover image (one per project); not in SYNC_ENTITIES.
  projectCovers: '++id | &projectId, updatedAt',
  // v60: local-only compile/export "edition" metadata; not in SYNC_ENTITIES.
  compileEditions: '++id | [projectId+createdAt], createdAt, projectId',
  // v44: the derived-artifact layer. `&[projectId+subsectionId]` is unique —
  // one live digest per scene, replaced rather than accumulated.
  sceneDigests: '++id | &[projectId+subsectionId], contentHash, projectId, subsectionId, updatedAt',
  // v45: hierarchical digest rollup + entity-state timeline for contradiction detection.
  // v55: per branch, so a what-if copy cannot overwrite its source's rollups.
  chapterDigests:
    '++id | &[projectId+branchId+chapterNumber], [projectId+chapterNumber], branchId, chapterNumber, contentHash, projectId, updatedAt, volumeId',
  volumeDigests:
    '++id | &[projectId+branchId+volumeId], [projectId+volumeId], branchId, contentHash, projectId, updatedAt, volumeId',
  // v47: +[projectId+sceneId] (replace-per-scene, and the key the previously
  // unreachable per-scene query needed), +[projectId+chapterNumber] (chapter
  // slice), +[projectId+entityType+entityId] (which getEntityStatesForEntity
  // queried without it ever having been declared).
  entityStates:
    '++id | &[projectId+entityType+entityId+sceneId], [projectId+chapterNumber], [projectId+entityType+entityId], [projectId+sceneId], entityId, entityType, projectId, sceneId, stateHash, updatedAt',
  projects:
    '++id | apiId, createdAt, genre, lastSyncedAt, name, syncStatus, synopsis, updatedAt, userId',
  researchChunks:
    '++id | chunkIndex, documentId, embeddingStatus, lastSyncedAt, projectId, syncStatus',
  researchDocuments:
    '++id | apiId, fileName, fileType, importedAt, lastSyncedAt, projectId, syncStatus',
  // v67: local-only layout metadata for research PDFs; one row per document.
  researchDocumentLayouts: 'documentId | [projectId+createdAt], createdAt, projectId',
  researchTags: '++id | [projectId+name], lastSyncedAt, name, projectId, syncStatus',
  revisionComments:
    '++id | comment, createdAt, endOffset, paragraphIndex, projectId, selectedText, startOffset',
  sceneLabels:
    '++id | [storyId+reviewerName], createdAt, overallLabel, reviewerName, sceneId, storyId',
  sections:
    '++id | *charactersPresent, *tags, [projectId+branchId], apiId, branchId, lastSyncedAt, location, order, pov, projectId, status, summary, syncStatus, title, volumeId',
  sessionArchive: '++id | [projectId+timestamp], projectId, signal, timestamp, type',
  snapshots:
    '++id | [projectId+chapterId+timestamp], [projectId+chapterId], chapterId, label, projectId, timestamp',
  snippets: '++id | count, lastSeen, projectId, word',
  sparkHistory: '++id | [projectId+type], blueprint, createdAt, projectId, prompt, type',
  storyDocuments: '++id | [projectId+docType], content, docType, projectId, updatedAt',
  storyElements: '++id | data, height, projectId, title, type, width, x, y',
  storyShapeAnalysis:
    '++id | [projectId+sceneId], [projectId+version], analyzedAt, projectId, sceneId, version',
  storyStateSnapshots: '++id | [projectId+timestamp], projectId, timestamp',
  subsections:
    '++id | *charactersPresent, *tags, [projectId+branchId], apiId, branchId, content, contentStatus, lastSyncedAt, location, order, pov, projectId, sectionId, summary, syncStatus, title, wordCount',
  users: '++id | &username, createdAt, displayName, passwordHash',
  voiceProfiles: '++id | createdAt, projectId, updatedAt',
  volumeEntities:
    '++id | &[volumeId+entityType+entityId], apiId, assignedAt, entityId, entityType, isPrimary, lastSyncedAt, syncStatus, volumeId',
  volumes:
    '++id | apiId, chapterIds, color, description, lastSyncedAt, projectId, syncStatus, title'
}

describe('resolved Dexie schema', () => {
  let actual = {}
  let verno = 0
  beforeAll(async () => {
    await db.open()
    verno = db.verno
    for (const t of db.tables) {
      const primKey = t.schema.primKey.src
      const indexes = t.schema.indexes.map((i) => i.src).sort()
      actual[t.name] = `${primKey} | ${indexes.join(', ')}`
    }
  })

  it('opens at the expected version', () => {
    expect(verno).toBe(67)
  })

  it('has exactly the expected set of tables', () => {
    expect(Object.keys(actual).sort()).toEqual(Object.keys(EXPECTED).sort())
  })

  it('resolves every table to the expected primary key + indexes', () => {
    expect(actual).toEqual(EXPECTED)
  })
})
