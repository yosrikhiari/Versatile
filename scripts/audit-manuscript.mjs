/**
 * Offline audit of committed prose — repetition, cross-scene reuse, opening
 * collapse — read from the current project rows rather than stale LevelDB
 * history.
 *
 * The old implementation scanned raw LevelDB bytes, so deleted scenes,
 * auto-save snapshots and old values in WAL/SSTable files were counted as
 * manuscript scenes. This version copies the browser's IndexedDB directory
 * into a temporary profile, opens that copy at the same origin, and reads the
 * active main-branch `subsections` rows through a real IndexedDB client.
 *
 * No AI calls and no app boot are required. The live profile is never written
 * to; the temporary copy is deleted afterwards. `--json <export.json>` remains
 * available for an already-exported project.
 *
 *   node scripts/audit-manuscript.mjs                    # autodetect the browser profile
 *   node scripts/audit-manuscript.mjs --idb <leveldb-dir>
 *   node scripts/audit-manuscript.mjs --project "The Shattered Crown"
 *   node scripts/audit-manuscript.mjs --json <export.json>
 *   node scripts/audit-manuscript.mjs --fail-over 0.15   # non-zero exit past a threshold
 */
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
  copyFileSync,
  statSync,
  rmSync
} from 'fs'
import { resolve, dirname, join, basename } from 'path'
import { fileURLToPath } from 'url'
import { tmpdir } from 'os'
import {
  auditManuscript,
  selectActiveManuscript,
  strip,
  words,
  MIN_AUDITED_SCENE_WORDS
} from './lib/manuscriptAudit.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPORTS_DIR = resolve(__dirname, '..', 'reports')

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const say = (...a) => console.log(...a)

// ── Locating the database ────────────────────────────────────────────────────
// IndexedDB is origin- AND profile-scoped, so the same app in two browsers has
// two unrelated databases. Ranking by mtime picks the one actually in use.
const PROFILE_CANDIDATES = [
  ['Edge', 'Microsoft/Edge/User Data/Default/IndexedDB'],
  ['Chrome', 'Google/Chrome/User Data/Default/IndexedDB'],
  ['Brave', 'BraveSoftware/Brave-Browser/User Data/Default/IndexedDB']
]

function autodetectIdb(port) {
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData) return null
  const found = []
  for (const [label, rel] of PROFILE_CANDIDATES) {
    const dir = join(localAppData, rel, `http_localhost_${port}.indexeddb.leveldb`)
    if (!existsSync(dir)) continue
    let newest = 0
    for (const f of readdirSync(dir)) {
      if (!/\.(log|ldb)$/.test(f)) continue
      const { mtimeMs } = statSafe(join(dir, f))
      if (mtimeMs > newest) newest = mtimeMs
    }
    found.push({ label, dir, newest })
  }
  if (found.length === 0) return null
  found.sort((a, b) => b.newest - a.newest)
  return found[0]
}

function statSafe(p) {
  try {
    return statSync(p)
  } catch {
    return { mtimeMs: 0 }
  }
}

// ── Reading current rows through IndexedDB ───────────────────────────────────
function localhostOriginFor(idbDir) {
  const dirName = basename(idbDir)
  const match = /^http_localhost_(\d+)\.indexeddb\.leveldb$/.exec(dirName)
  if (!match) {
    throw new Error(
      `Unsupported IndexedDB directory "${dirName}"; expected http_localhost_<port>.indexeddb.leveldb.`
    )
  }
  return { dirName, origin: `http://localhost:${match[1]}` }
}

/** Copy the LevelDB directory into a throwaway profile; browser keeps LOCK. */
function copyIdbDirectory(sourceDir, targetDir) {
  mkdirSync(targetDir, { recursive: true })
  for (const file of readdirSync(sourceDir)) {
    if (file === 'LOCK' || file === 'LOG' || file === 'LOG.old') continue
    try {
      copyFileSync(join(sourceDir, file), join(targetDir, file))
    } catch {
      // A file being compacted mid-read is expected; the rest still gives a
      // representative snapshot.
    }
  }
}

async function readProfileRows(idbDir) {
  const { dirName, origin } = localhostOriginFor(idbDir)
  const tempRoot = join(tmpdir(), `versatile-audit-${Date.now()}-${process.pid}`)
  const profileDir = join(tempRoot, 'profile')
  const targetIdbDir = join(profileDir, 'Default', 'IndexedDB', dirName)
  copyIdbDirectory(idbDir, targetIdbDir)

  let chromium
  try {
    ;({ chromium } = await import('playwright'))
  } catch (err) {
    rmSync(tempRoot, { recursive: true, force: true })
    throw new Error(
      `Playwright is required to read current IndexedDB rows (${err.message}). Run npm install or pass --json <export.json>.`
    )
  }

  const requestedChannel = process.env.AUDIT_BROWSER_CHANNEL
  const channels = requestedChannel ? [requestedChannel] : ['msedge', null]
  const failures = []
  let context = null
  for (const channel of channels) {
    try {
      context = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        ...(channel ? { channel } : {})
      })
      break
    } catch (err) {
      failures.push(`${channel || 'bundled chromium'}: ${err.message}`)
    }
  }
  if (!context) {
    rmSync(tempRoot, { recursive: true, force: true })
    throw new Error(
      `Could not launch a browser to read IndexedDB (${failures.join('; ')}). Install Edge or Chromium, set AUDIT_BROWSER_CHANNEL, or pass --json <export.json>.`
    )
  }

  try {
    await context.route('**/*', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>manuscript-audit</title><body></body>'
      })
    )
    const page = context.pages()[0] || (await context.newPage())
    await page.goto(`${origin}/`)
    return await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('VersatileDB')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => resolve(req.result)
      })
      try {
        const storeNames = new Set([...db.objectStoreNames])
        const read = (name) =>
          new Promise((resolve, reject) => {
            if (!storeNames.has(name)) {
              resolve([])
              return
            }
            const tx = db.transaction([name], 'readonly')
            const req = tx.objectStore(name).getAll()
            req.onsuccess = () => resolve(req.result)
            req.onerror = () => reject(req.error)
          })
        return {
          projects: await read('projects'),
          sections: await read('sections'),
          subsections: await read('subsections'),
          volumes: await read('volumes'),
          branches: await read('branches')
        }
      } finally {
        db.close()
      }
    })
  } finally {
    await context.close().catch(() => {})
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const jsonPath = arg('json', null)
  const idbPath = arg('idb', null)
  const port = arg('port', '5173')
  const projectArg = arg('project', null)
  const failOver = Number(arg('fail-over', NaN))
  const dumpDir = arg('dump-scenes', null)

  let scenes = []
  let source = ''
  let selectedProject = null
  let selectedBranch = null

  if (jsonPath) {
    const data = JSON.parse(readFileSync(jsonPath, 'utf8'))
    const rows = data.subsections || data.scenes || (Array.isArray(data) ? data : [])
    scenes = rows
      .map((r) => r.content || r.prose || '')
      .filter((t) => words(strip(t)).length >= MIN_AUDITED_SCENE_WORDS)
    source = jsonPath
  } else {
    let dir = idbPath
    if (!dir) {
      const found = autodetectIdb(port)
      if (!found) {
        say(`No IndexedDB found for http://localhost:${port}. Pass --idb <dir> or --json <export>.`)
        process.exit(2)
      }
      dir = found.dir
      say(`Using ${found.label} profile: ${dir}`)
    }
    const rows = await readProfileRows(dir)
    const selected = selectActiveManuscript({ ...rows, project: projectArg })
    selectedProject = selected.project
    selectedBranch = selected.branch
    scenes = selected.scenes.map((s) => s.content)
    source = dir
  }

  if (scenes.length === 0) {
    say('No prose found. If the app stores scenes elsewhere, pass --json an export instead.')
    process.exit(2)
  }

  const report = auditManuscript(scenes)
  const {
    sceneCount,
    totalWords,
    totalUniqueWords: totalUnique,
    overallDuplicateRatio: overall,
    perScene,
    crossSceneReuse: reuse,
    openingCollapse: openings
  } = report

  say('')
  say('MANUSCRIPT AUDIT')
  say('='.repeat(78))
  say(`  source: ${source}`)
  if (selectedProject) {
    say(
      `  project: ${selectedProject.name} (id ${selectedProject.id})${
        selectedBranch ? ` · branch ${selectedBranch}` : ''
      }`
    )
  }
  say(`  scenes: ${sceneCount}   words: ${totalWords}   unique: ${totalUnique}`)
  say(`  overall duplicate share: ${Math.round(overall * 100)}%`)
  say('')
  say('  scene    words    uniq    dup%   worst 6-gram')
  say('  ' + '-'.repeat(74))
  for (const r of perScene) {
    say(
      `  ${String(r.scene).padStart(5)} ${String(r.words).padStart(8)} ${String(r.uniqueWords).padStart(7)} ${String(Math.round(r.duplicateRatio * 100)).padStart(6)}%   ${r.worstNgram.count}x "${r.worstNgram.ngram.slice(0, 40)}"`
    )
  }

  if (reuse.length) {
    say('')
    say(`  CROSS-SCENE REUSE — ${reuse.length} sentences appear verbatim in 2+ scenes:`)
    for (const r of reuse.slice(0, 8)) {
      say(`    in ${r.scenes} scenes (${r.occurrences}x): "${r.sentence}"`)
    }
  }

  if (openings.length) {
    say('')
    say('  OPENING COLLAPSE — scenes sharing their first six words:')
    for (const g of openings) say(`    scenes [${g.scenes.join(', ')}]: "${g.prefix}"`)
  }

  mkdirSync(REPORTS_DIR, { recursive: true })
  const outPath = resolve(REPORTS_DIR, 'manuscript-audit.json')
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        generatedBy: 'audit-manuscript',
        source,
        ...(selectedProject
          ? {
              projectId: selectedProject.id,
              projectName: selectedProject.name,
              branch: selectedBranch
            }
          : {}),
        sceneCount,
        totalWords,
        totalUniqueWords: totalUnique,
        overallDuplicateRatio: overall,
        perScene,
        crossSceneReuse: reuse,
        openingCollapse: openings
      },
      null,
      2
    )
  )
  if (dumpDir) {
    // Raw scene HTML for downstream tooling (calibration fixtures, regen
    // identification). Rows carry no titles in this file; files are numbered
    // to match the per-scene table above.
    mkdirSync(dumpDir, { recursive: true })
    scenes.forEach((html, i) => {
      writeFileSync(resolve(dumpDir, `scene-${i}.html`), html)
    })
    say(`  dumped ${scenes.length} scenes to ${dumpDir}`)
  }
  if (!jsonPath) {
    say('')
    say('  NOTE — reads the active main-branch rows from a temporary copy of')
    say('  IndexedDB; snapshots, alternate branches and deleted history are ignored.')
  }

  say('')
  say(`  wrote ${outPath}`)

  if (Number.isFinite(failOver) && overall > failOver) {
    say(
      `  FAIL: duplicate share ${Math.round(overall * 100)}% exceeds threshold ${Math.round(failOver * 100)}%`
    )
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(`[audit:manuscript] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
