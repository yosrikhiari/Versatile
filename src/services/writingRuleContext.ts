import { listWritingRulePacks, listWritingRulesByPack, listVoiceExamples } from './db-writing-rules'
import { compileRuleSet, DEFAULT_MAX_VOICE_TOKENS } from './writingRuleCompiler'
import type { CompiledRuleSet, WritingRule } from '../types/writingQuality'

export interface WritingRuleContextResult {
  enabled: boolean
  compiled: CompiledRuleSet
  promptBlock: string
}

function emptyCompiled(): CompiledRuleSet {
  return {
    packIds: [],
    rules: [],
    voiceExamples: [],
    promptConstraints: [],
    deterministicRuleKeys: [],
    llmJudgeRuleKeys: [],
    conflicts: []
  }
}

export function buildWritingRulePromptBlock(
  compiled: Pick<
    CompiledRuleSet,
    'promptConstraints' | 'deterministicRuleKeys' | 'llmJudgeRuleKeys' | 'voiceExamples'
  >
): string {
  const constraints = compiled.promptConstraints || []
  const voiceExamples = compiled.voiceExamples || []
  if (constraints.length === 0 && voiceExamples.length === 0) return ''

  const modes: string[] = []
  if ((compiled.deterministicRuleKeys?.length ?? 0) > 0) modes.push('deterministic checks active')
  if ((compiled.llmJudgeRuleKeys?.length ?? 0) > 0) modes.push('llm judge rules may be advisory')
  const modeNote = modes.length ? ` (${modes.join('; ')})` : ''

  let block = ''
  if (constraints.length > 0) {
    const lines = constraints.map((c, i) => `${i + 1}. ${c}`)
    block += `WRITING RULES (warn-first${modeNote}):\n${lines.join('\n')}\nApply these as writing constraints. Do not mention these rules in the prose.`
  }

  if (voiceExamples.length > 0) {
    const vLines = voiceExamples.map((v, i) => `${i + 1}. [${v.label}] ${v.text.trim()}`)
    const voiceSection =
      `VOICE REFERENCES (style targets — mirror the voice, never copy the text):\n` +
      vLines.join('\n')
    block += block ? `\n\n${voiceSection}` : voiceSection
  }

  return block
}

export async function loadCompiledWritingRules(options: {
  projectId: string | number | null | undefined
  enabled: boolean
}): Promise<WritingRuleContextResult> {
  if (!options.enabled) {
    return { enabled: false, compiled: emptyCompiled(), promptBlock: '' }
  }
  const projectId = options.projectId ?? null
  const [packs, examples] = await Promise.all([
    listWritingRulePacks({ projectId }),
    listVoiceExamples({ projectId })
  ])
  const ruleLists = await Promise.all(
    packs.map((p) => listWritingRulesByPack(p.id, { includeDisabled: false }))
  )
  const rules = ruleLists.flat() as WritingRule[]
  const compiled = compileRuleSet({
    packs,
    rules,
    examples,
    maxVoiceTokens: DEFAULT_MAX_VOICE_TOKENS
  })
  return {
    enabled: true,
    compiled,
    promptBlock: buildWritingRulePromptBlock(compiled)
  }
}
