export const strip = (html) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
export const words = (text) => text.toLowerCase().match(/[a-z']+/g) || []
export const sentences = (text) =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)

export const MIN_AUDITED_SCENE_WORDS = 200

export function duplicateStats(text) {
  const seen = new Set()
  const kept = []
  for (const s of sentences(text)) {
    const key = s.toLowerCase().replace(/\s+/g, ' ')
    if (key.split(' ').length >= 5) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    kept.push(s)
  }
  const total = words(text).length
  const unique = words(kept.join(' ')).length
  return { total, unique, ratio: total ? +(1 - unique / total).toFixed(3) : 0 }
}

export function worstNgram(text, n = 6) {
  const w = words(text)
  const counts = new Map()
  for (let i = 0; i + n <= w.length; i++) {
    const g = w.slice(i, i + n).join(' ')
    counts.set(g, (counts.get(g) || 0) + 1)
  }
  let best = ['', 0]
  for (const [g, c] of counts) if (c > best[1]) best = [g, c]
  return { ngram: best[0], count: best[1] }
}

export function crossSceneReuse(texts, minWords = 8) {
  const where = new Map()
  texts.forEach((t, i) => {
    for (const s of sentences(t)) {
      if (s.split(/\s+/).length < minWords) continue
      const key = s.toLowerCase().replace(/\s+/g, ' ')
      if (!where.has(key)) where.set(key, { scenes: new Set(), count: 0, sample: s })
      const e = where.get(key)
      e.scenes.add(i)
      e.count++
    }
  })
  return [...where.values()]
    .filter((e) => e.scenes.size > 1)
    .sort((a, b) => b.scenes.size - a.scenes.size || b.count - a.count)
    .map((e) => ({ scenes: e.scenes.size, occurrences: e.count, sentence: e.sample.slice(0, 120) }))
}

/** Shared leading words between two openings — scene-beat collapse, cheaply. */
export function openingCollapse(texts) {
  const openings = texts.map((t) => sentences(t)[0] || '')
  const groups = []
  openings.forEach((o, i) => {
    const w = words(o).slice(0, 6).join(' ')
    const hit = groups.find((g) => g.prefix === w)
    if (hit) hit.scenes.push(i)
    else groups.push({ prefix: w, scenes: [i] })
  })
  return groups.filter((g) => g.scenes.length > 1)
}

export function auditManuscript(scenes) {
  const plain = scenes.map(strip)
  const perScene = plain.map((t, i) => {
    const dup = duplicateStats(t)
    const ng = worstNgram(t)
    return {
      scene: i,
      words: dup.total,
      uniqueWords: dup.unique,
      duplicateRatio: dup.ratio,
      worstNgram: ng
    }
  })
  const totalWords = perScene.reduce((s, r) => s + r.words, 0)
  const totalUnique = perScene.reduce((s, r) => s + r.uniqueWords, 0)
  const overall = totalWords ? +(1 - totalUnique / totalWords).toFixed(3) : 0
  return {
    sceneCount: scenes.length,
    totalWords,
    totalUniqueWords: totalUnique,
    overallDuplicateRatio: overall,
    perScene,
    crossSceneReuse: crossSceneReuse(plain).slice(0, 50),
    openingCollapse: openingCollapse(plain)
  }
}

const sameId = (a, b) => String(a) === String(b)

function inActiveBranch(row, mainBranchId) {
  if (mainBranchId == null) return true
  if (row.branchId == null) return true
  return sameId(row.branchId, mainBranchId)
}

function mainBranchFor(projectId, branches) {
  const projectBranches = branches.filter((b) => sameId(b.projectId, projectId))
  return (
    projectBranches.find((b) => b.name === 'main') ||
    projectBranches.find((b) => b.sourceBranchId == null) ||
    null
  )
}

function auditableScenesFor(data, projectId) {
  const { sections = [], subsections = [], volumes = [], branches = [] } = data
  const mainBranch = mainBranchFor(projectId, branches)
  const mainBranchId = mainBranch ? mainBranch.id : null
  const sectionById = new Map(
    sections
      .filter((s) => sameId(s.projectId, projectId) && inActiveBranch(s, mainBranchId))
      .map((s) => [String(s.id), s])
  )
  const volumeRank = new Map(
    volumes
      .filter((v) => sameId(v.projectId, projectId))
      .sort((a, b) => (a.order ?? a.id ?? 0) - (b.order ?? b.id ?? 0))
      .map((v, i) => [String(v.id), i])
  )

  const scenes = []
  for (const sub of subsections) {
    if (!sameId(sub.projectId, projectId)) continue
    if (!inActiveBranch(sub, mainBranchId)) continue
    const section = sectionById.get(String(sub.sectionId))
    if (!section) continue
    const content = typeof sub.content === 'string' ? sub.content : ''
    const wordCount = words(strip(content)).length
    if (wordCount < MIN_AUDITED_SCENE_WORDS) continue
    scenes.push({
      id: sub.id,
      title: sub.title || section.title || 'Untitled scene',
      content,
      wordCount,
      sectionId: section.id,
      sectionTitle: section.title || '',
      volumeId: section.volumeId ?? null,
      order: sub.order ?? sub.sceneNumber ?? 0,
      sortKey: [
        volumeRank.get(String(section.volumeId)) ?? Number.MAX_SAFE_INTEGER,
        section.order ?? 0,
        section.id ?? 0,
        sub.order ?? sub.sceneNumber ?? 0,
        sub.id ?? 0
      ]
    })
  }
  scenes.sort((a, b) => {
    for (let i = 0; i < a.sortKey.length; i++) {
      if (a.sortKey[i] !== b.sortKey[i]) return a.sortKey[i] - b.sortKey[i]
    }
    return 0
  })
  return {
    branch: mainBranch ? mainBranch.name : null,
    scenes: scenes.map(({ sortKey: _sortKey, ...scene }) => scene)
  }
}

/**
 * Select the active manuscript to audit from decoded Dexie rows.
 * Snapshots, empty outline rows, other branches and other projects are ignored.
 */
export function selectActiveManuscript(data = {}) {
  const { projects = [], sections = [], subsections = [], volumes = [], branches = [] } = data
  const requested = data.project ?? null

  if (requested != null) {
    const match = projects.find(
      (p) =>
        sameId(p.id, requested) ||
        String(p.name || '').toLowerCase() === String(requested).toLowerCase()
    )
    if (!match) {
      const names = projects.map((p) => `${p.name} (id ${p.id})`).join(', ')
      throw new Error(
        `Project "${requested}" was not found. Available projects: ${names || 'none'}.`
      )
    }
    const selected = auditableScenesFor({ sections, subsections, volumes, branches }, match.id)
    return { project: { id: match.id, name: match.name }, ...selected }
  }

  const candidates = projects
    .map((p) => ({
      project: p,
      selection: auditableScenesFor({ sections, subsections, volumes, branches }, p.id)
    }))
    .filter((entry) => entry.selection.scenes.length > 0)

  if (candidates.length === 0) {
    throw new Error('No project with auditable scenes was found in the database.')
  }
  if (candidates.length > 1) {
    const names = candidates.map((c) => `${c.project.name} (id ${c.project.id})`).join(', ')
    throw new Error(
      `Multiple projects have auditable scenes (${names}); pass --project <id or name>.`
    )
  }
  const only = candidates[0]
  return { project: { id: only.project.id, name: only.project.name }, ...only.selection }
}
