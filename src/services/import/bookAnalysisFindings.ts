import type { EvidenceFindingInput } from '../analysisEvidence'
import { hashContent } from '../generation/sceneDigest'
import { stripHtmlBlock } from '../../utils/textUtils'
import type { SceneExtraction } from './bookAnalysis'

/**
 * Turn book-analysis scene readings into evidence-linked findings (P3.2).
 *
 * Character/place findings try to anchor a verbatim quote + offsets in the
 * scene text; when no verbatim occurrence exists the reference stays inferred.
 * Key facts are model-extracted claims and stay inferred with a reason.
 * Ambiguous names that could not be merged are recorded as unresolved.
 */

export interface FindingSceneRef {
  subsectionId: string | number
  title: string
  chapterTitle: string
  html: string
}

export interface BookAnalysisFindingArgs {
  projectId: string | number
  runId: string | null
  scenes: FindingSceneRef[]
  extractions: Array<SceneExtraction | null>
  canonical: Map<string, string>
  ambiguous?: Array<{ name: string; candidates: string[] }>
}

const MAX_FINDINGS = 400

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function findQuote(
  text: string,
  needle: string
): { quote: string; offsets: { start: number; end: number } } | null {
  const trimmed = needle.trim()
  if (!trimmed || !text) return null
  let index = text.indexOf(trimmed)
  if (index === -1) {
    const re = new RegExp(escapeRegExp(trimmed), 'i')
    const match = re.exec(text)
    if (!match || match.index == null) return null
    index = match.index
  }
  const matchLen = trimmed.length
  // Expand to a sentence-ish excerpt around the hit, always an exact substring.
  const before = text.slice(0, index)
  const sentenceStart = Math.max(
    before.lastIndexOf('. '),
    before.lastIndexOf('! '),
    before.lastIndexOf('? '),
    before.lastIndexOf('\n')
  )
  const start = sentenceStart >= 0 ? sentenceStart + 1 : Math.max(0, index - 90)
  const after = text.slice(index + matchLen)
  const endRel = after.search(/[.!?](?:\s|$)|\n/)
  const end =
    endRel >= 0 ? index + matchLen + endRel + 1 : Math.min(text.length, index + matchLen + 90)
  const safeStart = Math.max(0, Math.min(start, index))
  const safeEnd = Math.max(index + matchLen, Math.min(text.length, end))
  return {
    quote: text.slice(safeStart, safeEnd).trim(),
    offsets: { start: safeStart, end: safeEnd }
  }
}

export function buildBookAnalysisFindings(args: BookAnalysisFindingArgs): EvidenceFindingInput[] {
  const findings: EvidenceFindingInput[] = []
  const push = (item: EvidenceFindingInput) => {
    if (findings.length < MAX_FINDINGS) findings.push(item)
  }
  const projectId = args.projectId
  for (let i = 0; i < args.scenes.length; i++) {
    const scene = args.scenes[i]
    const extraction = args.extractions[i]
    if (!extraction) continue
    const plain = stripHtmlBlock(scene.html)
    const sourceHash = hashContent(plain)
    const locationLabel = `${scene.chapterTitle} / ${scene.title}`
    const baseRef = {
      sourceKind: 'scene' as const,
      sourceId: scene.subsectionId,
      projectId,
      locationLabel,
      sourceHash
    }
    const seenNames = new Set<string>()
    for (const character of extraction.characters || []) {
      const canonicalName = args.canonical.get(character.name) || character.name
      if (!canonicalName || seenNames.has(`c:${canonicalName.toLowerCase()}`)) continue
      seenNames.add(`c:${canonicalName.toLowerCase()}`)
      const anchored = findQuote(plain, canonicalName) || findQuote(plain, character.name)
      const detail = [character.role, character.description].filter(Boolean).join(' — ')
      const ref = anchored
        ? { ...baseRef, quote: anchored.quote, offsets: anchored.offsets }
        : {
            ...baseRef,
            inferred: true,
            inferenceReason: 'Character name was not found verbatim in the scene text.'
          }
      push({
        projectId,
        runId: args.runId,
        kind: 'book_analysis_character',
        summary: `${canonicalName} appears in ${locationLabel}`,
        detail,
        provenance: [ref]
      })
    }
    for (const place of extraction.places || []) {
      const canonicalName = place.name
      if (!canonicalName || seenNames.has(`p:${canonicalName.toLowerCase()}`)) continue
      seenNames.add(`p:${canonicalName.toLowerCase()}`)
      const anchored = findQuote(plain, canonicalName)
      const detail = [place.type, place.description].filter(Boolean).join(' — ')
      const ref = anchored
        ? { ...baseRef, quote: anchored.quote, offsets: anchored.offsets }
        : {
            ...baseRef,
            inferred: true,
            inferenceReason: 'Place name was not found verbatim in the scene text.'
          }
      push({
        projectId,
        runId: args.runId,
        kind: 'book_analysis_place',
        summary: `${canonicalName} appears in ${locationLabel}`,
        detail,
        provenance: [ref]
      })
    }
    for (const fact of extraction.keyFacts || []) {
      const summary = String(fact || '').trim()
      if (!summary) continue
      push({
        projectId,
        runId: args.runId,
        kind: 'book_analysis_key_fact',
        summary,
        detail: `From ${locationLabel}`,
        provenance: [
          {
            ...baseRef,
            inferred: true,
            inferenceReason:
              'Model-extracted key fact; verify it against the scene before relying on it.'
          }
        ]
      })
    }
  }
  for (const amb of args.ambiguous || []) {
    push({
      projectId,
      runId: args.runId,
      kind: 'book_analysis_unresolved_alias',
      summary: `Name "${amb.name}" was not merged into one character`,
      detail: `Possible matches: ${amb.candidates.join(', ')}`,
      provenance: [
        {
          sourceKind: 'unknown',
          projectId,
          inferred: true,
          inferenceReason: 'Name could refer to more than one character; left unmerged for review.'
        }
      ]
    })
  }
  return findings
}
