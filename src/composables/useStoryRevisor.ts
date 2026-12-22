import { ref } from 'vue'
import { useProjectStore } from '../stores/projectStore'
import { aiGenerate } from './useAiService'
import { FEATURES } from '../config/ai'

/**
 * Short-circuit bar: scenes with no majors and at most this many minors
 * skip revision entirely. Named (not inline) because the boundary is a
 * product decision the audits keep relitigating — 2 skips, 3 revises.
 */
export const MAX_MINOR_ISSUES_SHORT_CIRCUIT = 2
/**
 * Word-count band for revisions, as a fraction of the draft: ±15%.
 * The prompt states it as a hard constraint and the retry enforces it.
 */
export const REVISION_WORD_TOLERANCE = 0.15
/**
 * Score floor for the short-circuit: a scene with few minors still revises
 * when the critic scored it below this. Provisional — needs real-model
 * calibration (mock evidence doesn't count). Fail-open: a missing score
 * leaves the count bar as the sole decider, exactly today's behaviour.
 */
export const MIN_SHORT_CIRCUIT_SCORE = 7

export function useStoryRevisor() {
  const isRevising = ref(false)

  async function reviseScene({
    draft,
    critiqueResult,
    sceneBrief,
    storyBible,
    existingEntitiesJson,
    focusInstructions,
    ledger
  }: {
    draft: any
    critiqueResult: any
    sceneBrief: any
    storyBible: any
    existingEntitiesJson: any
    focusInstructions: any
    ledger?: {
      projectId?: string | number | null
      runId?: string | null
      checkpointId?: string | null
      chapterId?: string | number | null
      sceneId?: string | number | null
      step?: string | null
    }
  }) {
    isRevising.value = true

    try {
      const majorIssues = critiqueResult.issues.filter((i: any) => i.severity === 'major')
      const minorIssues = critiqueResult.issues.filter((i: any) => i.severity === 'minor')

      const score = (critiqueResult as any)?.score
      if (
        majorIssues.length === 0 &&
        minorIssues.length <= MAX_MINOR_ISSUES_SHORT_CIRCUIT &&
        (typeof score !== 'number' || score >= MIN_SHORT_CIRCUIT_SCORE)
      ) {
        return draft
      }

      const issuesToFix = majorIssues.length > 0 ? majorIssues : minorIssues

      const wordCount = draft.split(/\s+/).length
      const maxWords = Math.round(wordCount * (1 + REVISION_WORD_TOLERANCE))
      const minWords = Math.round(wordCount * (1 - REVISION_WORD_TOLERANCE))

      const userPrompt = `Revise this scene draft to fix the following issues.

ISSUES TO FIX:
${issuesToFix.map((i: any) => `- [${i.severity}] ${i.type}: ${i.description}`).join('\n')}

${
  focusInstructions
    ? `IMPROVEMENT GUIDANCE (based on historical patterns, focus extra attention on these areas):
${focusInstructions}

`
    : ''
}SCENE BRIEF (for context):
- Title: ${sceneBrief.title}
- Emotional goal: ${sceneBrief.emotionalGoal}
- Characters: ${sceneBrief.charactersPresent.join(', ')}
- Tension: ${sceneBrief.tension}

STORY BIBLE CONTEXT:
${storyBible || '(No story bible)'}

EXISTING ENTITIES CONTEXT:
${existingEntitiesJson || '(No existing entities)'}

ORIGINAL DRAFT:
${draft}

CRITICAL - WORD COUNT CONSTRAINT:
The original draft is ${wordCount} words. Your revision MUST be between ${minWords} and ${maxWords} words. This is a hard constraint — count your words carefully before returning. Output ONLY the revised text with no additional commentary.`

      const projectStore = useProjectStore()
      const categoryType = projectStore.activeWorkspaceType || 'creative'
      const activePrompts = projectStore.getActivePrompts(categoryType)

      const response = await aiGenerate(userPrompt, activePrompts.revisor, {
        feature: FEATURES.STORY_GENERATION,
        temperature: 0.4,
        ledger: {
          projectId: ledger?.projectId ?? projectStore.currentProjectId ?? null,
          runId: ledger?.runId ?? null,
          checkpointId: ledger?.checkpointId ?? null,
          chapterId: ledger?.chapterId ?? null,
          sceneId: ledger?.sceneId ?? null,
          step: ledger?.step ?? 'revise-scene'
        }
      })

      let revisedText = response || draft

      const revisedWords = revisedText.trim().split(/\s+/).length
      if (revisedWords < minWords || revisedWords > maxWords) {
        const retryPrompt = `Your previous revision was ${revisedWords} words but must be between ${minWords} and ${maxWords}. Rewrite it to fit this exact word count. Output ONLY the revised text.

${revisedText}`
        const retryResponse = await aiGenerate(retryPrompt, activePrompts.revisor, {
          feature: FEATURES.STORY_GENERATION,
          temperature: 0.3,
          ledger: {
            projectId: ledger?.projectId ?? projectStore.currentProjectId ?? null,
            runId: ledger?.runId ?? null,
            checkpointId: ledger?.checkpointId ?? null,
            chapterId: ledger?.chapterId ?? null,
            sceneId: ledger?.sceneId ?? null,
            step: 'revise-scene-retry'
          }
        })
        if (retryResponse) revisedText = retryResponse
      }

      return revisedText
    } catch {
      return draft
    } finally {
      isRevising.value = false
    }
  }

  return { reviseScene, isRevising }
}
