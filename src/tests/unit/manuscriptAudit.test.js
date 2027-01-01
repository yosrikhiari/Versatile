import { describe, it, expect } from 'vitest'
import { selectActiveManuscript, auditManuscript } from '../../../scripts/lib/manuscriptAudit.mjs'

function prose(prefix, count) {
  return `<p>${Array.from({ length: count }, (_, i) => `${prefix}${i}`).join(' ')}.</p>`
}

function fixture(overrides = {}) {
  return {
    projects: [
      { id: 1, name: 'The Shattered Crown' },
      { id: 2, name: 'Epitome' }
    ],
    branches: [
      { id: 1, projectId: 1, name: 'main' },
      { id: 2, projectId: 1, name: 'alt', sourceBranchId: 1 },
      { id: 3, projectId: 2, name: 'main' }
    ],
    volumes: [
      { id: 1, title: 'Default' },
      { id: 2, projectId: 1, title: 'Volume 1' },
      { id: 33, projectId: 1, title: 'Volume 23' }
    ],
    sections: [
      { id: 1, projectId: 1, title: 'The Shattered Crown', order: 0, volumeId: 2, branchId: 1 },
      { id: 4, projectId: 1, title: 'The Shadowed Watcher', order: 3, volumeId: 2, branchId: 1 },
      {
        id: 102,
        projectId: 1,
        title: 'Opening - The Call of Aetherion',
        order: 0,
        volumeId: 33,
        branchId: 1
      },
      { id: 200, projectId: 1, title: 'Other branch', order: 0, volumeId: 2, branchId: 2 },
      { id: 101, projectId: 2, title: 'Epitome', order: 0, branchId: 3 }
    ],
    subsections: [
      {
        id: 1,
        projectId: 1,
        sectionId: 1,
        branchId: 1,
        title: 'The Shattered Crown',
        order: 0,
        content: '<p></p>',
        wordCount: 0
      },
      {
        id: 2,
        projectId: 1,
        sectionId: 1,
        branchId: 1,
        title: 'The Library of Echoes',
        order: 1,
        content: prose('library', 210),
        wordCount: 210
      },
      {
        id: 5,
        projectId: 1,
        sectionId: 1,
        branchId: 1,
        title: 'Short Sketch',
        order: 2,
        content: '<p>too short to audit</p>',
        wordCount: 4
      },
      {
        id: 12,
        projectId: 1,
        sectionId: 4,
        branchId: 1,
        title: 'The Escape',
        order: 2,
        content: prose('escape', 220),
        wordCount: 220
      },
      {
        id: 304,
        projectId: 1,
        sectionId: 102,
        branchId: 1,
        title: 'The Unfortunate Discovery',
        order: 0,
        content: prose('discovery', 230),
        wordCount: 230
      },
      {
        id: 400,
        projectId: 1,
        sectionId: 200,
        branchId: 2,
        title: 'Alternate Branch Scene',
        order: 0,
        content: prose('branch', 250),
        wordCount: 250
      },
      {
        id: 600,
        projectId: 2,
        sectionId: 101,
        branchId: 3,
        title: 'Epitome Opening',
        order: 0,
        content: prose('epitome', 200),
        wordCount: 200
      }
    ],
    ...overrides
  }
}

describe('selectActiveManuscript', () => {
  it('selects the main-branch populated scenes of the named project in reading order', () => {
    const result = selectActiveManuscript({
      ...fixture(),
      project: 'The Shattered Crown'
    })

    expect(result.project).toEqual({ id: 1, name: 'The Shattered Crown' })
    expect(result.scenes.map((s) => s.id)).toEqual([2, 12, 304])
    expect(result.scenes.map((s) => s.title)).toEqual([
      'The Library of Echoes',
      'The Escape',
      'The Unfortunate Discovery'
    ])
    expect(result.scenes.map((s) => s.sectionTitle)).toEqual([
      'The Shattered Crown',
      'The Shadowed Watcher',
      'Opening - The Call of Aetherion'
    ])
    expect(result.scenes[0].content).toContain('library0')
  })

  it('accepts a numeric string project id and ignores empty or short rows', () => {
    const result = selectActiveManuscript({ ...fixture(), project: '1' })
    expect(result.project.id).toBe(1)
    expect(result.scenes).toHaveLength(3)
    expect(result.scenes.some((s) => s.id === 1 || s.id === 5)).toBe(false)
  })

  it('auto-selects the project when only one project has auditable scenes', () => {
    const data = fixture({
      subsections: fixture().subsections.filter((s) => s.projectId !== 2)
    })
    const result = selectActiveManuscript(data)
    expect(result.project.id).toBe(1)
    expect(result.scenes.map((s) => s.id)).toEqual([2, 12, 304])
  })

  it('refuses to guess when multiple projects have auditable scenes', () => {
    expect(() => selectActiveManuscript(fixture())).toThrow(
      /multiple projects.*--project|Epitome.*The Shattered Crown/i
    )
  })

  it('throws an actionable error for an unknown project', () => {
    expect(() => selectActiveManuscript({ ...fixture(), project: 'Missing Book' })).toThrow(
      /Missing Book|not found|unknown project/i
    )
  })
})

describe('auditManuscript', () => {
  it('reports zero degradation for clean active scenes', () => {
    const report = auditManuscript([
      '<p>The harbor lay quiet beneath a pale winter dawn. Gulls wheeled above the silent fishing boats. Kaelen counted every rope before he left the dock.</p>',
      '<p>Mist curled around the old stone tower on the hill. A single lantern burned behind the eastern window. He climbed the stair without making a sound.</p>'
    ])

    expect(report.sceneCount).toBe(2)
    expect(report.totalWords).toBeGreaterThan(0)
    expect(report.totalUniqueWords).toBe(report.totalWords)
    expect(report.overallDuplicateRatio).toBe(0)
    expect(report.perScene).toHaveLength(2)
    expect(report.perScene[0].duplicateRatio).toBe(0)
    expect(report.crossSceneReuse).toEqual([])
    expect(report.openingCollapse).toEqual([])
  })

  it('measures repeated sentences, cross-scene reuse, and opening collapse', () => {
    const opening = 'Kaelen walked into the silent hall.'
    const repeated = 'He had spent his life searching for answers in the dark.'
    const report = auditManuscript([
      `<p>${opening} ${repeated} ${repeated} A lantern flickered above the western stair.</p>`,
      `<p>${opening} ${repeated} Another line about the hollow king and his crown.</p>`
    ])

    expect(report.overallDuplicateRatio).toBeGreaterThan(0)
    expect(report.crossSceneReuse.some((r) => /spent his life searching/i.test(r.sentence))).toBe(
      true
    )
    expect(report.openingCollapse).toEqual([
      { prefix: 'kaelen walked into the silent hall', scenes: [0, 1] }
    ])
  })
})
