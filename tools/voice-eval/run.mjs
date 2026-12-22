#!/usr/bin/env node
/**
 * Voice-eval operator entry point (P2.7).
 *
 *   npx vite-node tools/voice-eval/run.mjs run \
 *     --fixtures docs/writing-quality/voice-eval/fixtures.synthetic.jsonl \
 *     --drafts path/to/drafts.json --rules path/to/rules.json \
 *     --provider ollama --model qwen3:8b --out reports/voice-eval/record.json
 *   npx vite-node tools/voice-eval/run.mjs open reports/voice-eval/record.json
 *   npx vite-node tools/voice-eval/run.mjs export reports/voice-eval/record.json --format md
 *
 * Fixtures must be synthetic, user-authored, or explicitly licensed. Human
 * labels are optional, opt-in, and de-identified; there is no authorship score
 * and no production quality gate.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  buildVoiceEvalRecord,
  exportVoiceEvalRecordMarkdown,
  formatVoiceEvalRecordSummary,
  parseVoiceEvalRecordJson,
  parseVoiceFixturesJsonl,
  serializeVoiceEvalRecord
} from '../../src/services/voiceEvalOperator'

const DEFAULT_FIXTURES = 'docs/writing-quality/voice-eval/fixtures.synthetic.jsonl'

function usage() {
  console.log(`Voice-eval operator entry point (P2.7)

Commands:
  run       Load fixtures + draft outputs, run deterministic voice eval, save a record
  open      Read a saved record back and print its summary
  export    Re-export a saved record as canonical JSON or Markdown

run flags:
  --fixtures <path>    Synthetic/licensed JSONL fixtures (default: ${DEFAULT_FIXTURES})
  --drafts <path>      JSON array (or { drafts: [...] }) of draft outputs
  --rules <path>       JSON { packs, rules, examples? } rule set (optional)
  --labels <path>      JSON { optIn: true, deidentified: true, manualLabels?, humanJudgments? }
  --revisions <path>   JSON { fixtureRevision?, promptRevision?, ruleRevision?, rubricVersion? }
  --provider <name>    Provider id (omit to record unknown/null)
  --model <name>       Model id (omit to record unknown/null)
  --settings <path>    JSON object of generation settings (optional)
  --suite <name>       Suite label (default: fixture suite)
  --out <path>         Where to save the record (default: reports/voice-eval/<id>.json)

open/export flags:
  --format json|md     Export format for export (default: json)
  --out <path>         Write output to a file instead of stdout
  --json               For open: print canonical JSON instead of summary

Exit codes: 0 ok, 1 invalid input or failed validation.
`)
}

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1)
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags[arg.slice(2)] = argv[++i]
      } else {
        flags[arg.slice(2)] = true
      }
    } else {
      positional.push(arg)
    }
  }
  return { flags, positional }
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(resolve(path), 'utf8'))
  } catch (err) {
    throw new Error(`Could not read ${label} JSON from ${path}: ${err?.message || err}`)
  }
}

function readText(path, label) {
  try {
    return readFileSync(resolve(path), 'utf8')
  } catch (err) {
    throw new Error(`Could not read ${label} from ${path}: ${err?.message || err}`)
  }
}

function readLabels(path) {
  const parsed = readJson(path, 'labels')
  if (!parsed || parsed.optIn !== true || parsed.deidentified !== true) {
    throw new Error(
      'Human labels require explicit opt-in and de-identification: the labels file must set "optIn": true and "deidentified": true.'
    )
  }
  return {
    manualLabels: parsed.manualLabels,
    humanJudgments: parsed.humanJudgments
  }
}

function cmdRun(flags) {
  const fixturesPath = flags.fixtures || DEFAULT_FIXTURES
  if (!flags.drafts) throw new Error('run requires --drafts <path>.')
  const fixtures = parseVoiceFixturesJsonl(readText(fixturesPath, 'fixtures'))
  const draftsRaw = readJson(flags.drafts, 'drafts')
  const drafts = Array.isArray(draftsRaw) ? draftsRaw : draftsRaw?.drafts
  if (!Array.isArray(drafts)) {
    throw new Error('Drafts file must be a JSON array or { "drafts": [...] }.')
  }
  const ruleSet = flags.rules ? readJson(flags.rules, 'rules') : {}
  const labels = flags.labels ? readLabels(flags.labels) : {}
  const revisions = flags.revisions ? readJson(flags.revisions, 'revisions') : null
  const settings = flags.settings ? readJson(flags.settings, 'settings') : null
  const suite = flags.suite || fixtures[0]?.suite || null

  const record = buildVoiceEvalRecord({
    fixtures,
    drafts,
    packs: Array.isArray(ruleSet.packs) ? ruleSet.packs : [],
    rules: Array.isArray(ruleSet.rules) ? ruleSet.rules : [],
    examples: Array.isArray(ruleSet.examples) ? ruleSet.examples : [],
    suite,
    revisions,
    provider: flags.provider || null,
    model: flags.model || null,
    settings: settings && typeof settings === 'object' ? settings : null,
    manualLabels: labels.manualLabels,
    humanJudgments: labels.humanJudgments
  })
  const outPath = resolve(
    typeof flags.out === 'string' ? flags.out : `reports/voice-eval/${record.id}.json`
  )
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, serializeVoiceEvalRecord(record), 'utf8')
  console.log(formatVoiceEvalRecordSummary(record))
  console.log(`\nSaved record: ${outPath}`)
}

function loadRecord(path) {
  if (!path) throw new Error('A record path is required.')
  return parseVoiceEvalRecordJson(readText(path, 'voice-eval record'))
}

function cmdOpen(flags, positional) {
  const record = loadRecord(positional[0])
  console.log(flags.json ? serializeVoiceEvalRecord(record) : formatVoiceEvalRecordSummary(record))
}

function cmdExport(flags, positional) {
  const record = loadRecord(positional[0])
  const format = String(flags.format || 'json').toLowerCase()
  let body
  if (format === 'json') body = serializeVoiceEvalRecord(record)
  else if (format === 'md' || format === 'markdown') body = exportVoiceEvalRecordMarkdown(record)
  else throw new Error(`Unknown export format "${format}" (use json or md).`)
  if (flags.out) {
    const outPath = resolve(String(flags.out))
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, body, 'utf8')
    console.log(`Exported ${format} record to ${outPath}`)
  } else {
    console.log(body)
  }
}

function main() {
  const argv = process.argv.slice(2)
  const command = argv[0]
  const { flags, positional } = parseArgs(argv.slice(1))
  if (!command || command === '--help' || command === '-h' || flags.help) {
    usage()
    return
  }
  if (command === 'run') return cmdRun(flags)
  if (command === 'open') return cmdOpen(flags, positional)
  if (command === 'export') return cmdExport(flags, positional)
  throw new Error(`Unknown command "${command}". Try --help.`)
}

try {
  main()
} catch (err) {
  console.error(`voice-eval: ${err?.message || err}`)
  process.exitCode = 1
}
