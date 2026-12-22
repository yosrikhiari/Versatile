import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  LiveDraftBridge,
  proseToHtml,
  countProseWords
} from '../../composables/generation/writing/liveDraft'

describe('proseToHtml', () => {
  it('turns blank-line-separated prose into paragraphs', () => {
    expect(proseToHtml('First para.\n\nSecond para.')).toBe('<p>First para.</p><p>Second para.</p>')
  })

  it('keeps a single newline inside a paragraph as a soft break', () => {
    expect(proseToHtml('"Run," she said.\nHe ran.')).toBe('<p>"Run," she said.<br>He ran.</p>')
  })

  it('collapses runs of blank lines into one break', () => {
    expect(proseToHtml('A.\n\n\n\nB.')).toBe('<p>A.</p><p>B.</p>')
  })

  it('turns markdown emphasis into em/strong and leaves lone asterisks alone', () => {
    expect(proseToHtml('The *Vespera* was gone.')).toBe('<p>The <em>Vespera</em> was gone.</p>')
    expect(proseToHtml('She said **no**.')).toBe('<p>She said <strong>no</strong>.</p>')
    expect(proseToHtml('a _quiet_ word')).toBe('<p>a <em>quiet</em> word</p>')
    expect(proseToHtml('* * *')).toBe('<p>* * *</p>')
    expect(proseToHtml('snake_case_name')).toBe('<p>snake_case_name</p>')
  })

  it('escapes markup so model output cannot inject nodes', () => {
    expect(proseToHtml('a < b & c > d')).toBe('<p>a &lt; b &amp; c &gt; d</p>')
  })

  it('returns empty string for empty or whitespace-only input', () => {
    expect(proseToHtml('')).toBe('')
    expect(proseToHtml('   \n\n  ')).toBe('')
    expect(proseToHtml(null)).toBe('')
    expect(proseToHtml(undefined)).toBe('')
  })

  it('normalizes CRLF', () => {
    expect(proseToHtml('A.\r\n\r\nB.')).toBe('<p>A.</p><p>B.</p>')
  })
})

describe('countProseWords', () => {
  it('counts words without counting empty splits', () => {
    expect(countProseWords('  one   two \n three  ')).toBe(3)
    expect(countProseWords('')).toBe(0)
    expect(countProseWords(null)).toBe(0)
  })
})

describe('LiveDraftBridge', () => {
  let store
  let bridge

  beforeEach(() => {
    vi.useFakeTimers()
    store = {
      subsections: [
        { id: 's1', sectionId: 'sec1', content: '', wordCount: 0 },
        { id: 's2', sectionId: 'sec1', content: '', wordCount: 0 },
        { id: 's3', sectionId: 'sec2', content: '', wordCount: 0 }
      ],
      activeSectionId: null,
      activeSubsectionId: null,
      setActiveSection(id) {
        this.activeSectionId = id
      },
      setActiveSubsection(id) {
        this.activeSubsectionId = id
      }
    }
    bridge = new LiveDraftBridge(store)
  })

  it('opens the scene it starts writing in the editor', () => {
    bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
    expect(store.activeSubsectionId).toBe('s1')
    expect(store.activeSectionId).toBe('sec1')
  })

  it('streams prose into that scene as HTML', () => {
    bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
    bridge.push('s1', 'The door opened.')
    vi.advanceTimersByTime(200)
    expect(store.subsections[0].content).toBe('<p>The door opened.</p>')
    expect(store.subsections[0].wordCount).toBe(3)
  })

  it('keeps parallel scenes in their own subsections instead of interleaving', () => {
    bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
    bridge.begin({ sceneIndex: 1, subsectionId: 's2' })
    bridge.push('s1', 'Scene one text.')
    bridge.push('s2', 'Scene two text.')
    vi.advanceTimersByTime(200)
    expect(store.subsections[0].content).toBe('<p>Scene one text.</p>')
    expect(store.subsections[1].content).toBe('<p>Scene two text.</p>')
  })

  it('follows the lowest in-flight scene, not the most recently started', () => {
    bridge.begin({ sceneIndex: 2, subsectionId: 's3' })
    expect(store.activeSubsectionId).toBe('s3')
    // A lower-numbered scene starting later must not steal focus mid-scene…
    bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
    expect(store.activeSubsectionId).toBe('s3')
    // …but when the focused scene finishes, focus moves to the lowest remaining.
    bridge.finish('s3')
    expect(store.activeSubsectionId).toBe('s1')
  })

  it('flushes the final prose on finish without waiting for the timer', () => {
    bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
    bridge.push('s1', 'Half a sentence')
    bridge.push('s1', 'Half a sentence, then the rest.')
    bridge.finish('s1')
    expect(store.subsections[0].content).toBe('<p>Half a sentence, then the rest.</p>')
  })

  it('does not write an abandoned scene', () => {
    bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
    bridge.push('s1', 'partial')
    bridge.abandon('s1')
    vi.advanceTimersByTime(500)
    expect(store.subsections[0].content).toBe('')
  })

  it('marks streamed prose as generating so the editor can flag it unsaved', () => {
    bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
    bridge.push('s1', 'The door opened.')
    vi.advanceTimersByTime(200)
    expect(store.subsections[0].content).toBe('<p>The door opened.</p>')
    expect(store.subsections[0].contentStatus).toBe('generating')
  })

  it('restores the previous row when a flushed draft is abandoned', () => {
    store.subsections[0] = {
      ...store.subsections[0],
      content: '<p>Existing prose.</p>',
      wordCount: 2,
      contentStatus: 'generated'
    }
    bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
    bridge.push('s1', 'Partial draft that failed.')
    vi.advanceTimersByTime(200)
    expect(store.subsections[0].content).toBe('<p>Partial draft that failed.</p>')
    expect(store.subsections[0].contentStatus).toBe('generating')
    bridge.abandon('s1')
    expect(store.subsections[0].content).toBe('<p>Existing prose.</p>')
    expect(store.subsections[0].wordCount).toBe(2)
    expect(store.subsections[0].contentStatus).toBe('generated')
  })

  it('ignores scenes with no subsection id', () => {
    bridge.begin({ sceneIndex: 0, subsectionId: null })
    bridge.push(null, 'text')
    vi.advanceTimersByTime(200)
    expect(store.activeSubsectionId).toBeNull()
  })

  it('writes nothing when disabled', () => {
    bridge.setEnabled(false)
    bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
    bridge.push('s1', 'text')
    vi.advanceTimersByTime(200)
    expect(store.subsections[0].content).toBe('')
    expect(store.activeSubsectionId).toBeNull()
  })

  it('focusSubsection opens a finished scene', () => {
    bridge.focusSubsection('s2')
    expect(store.activeSubsectionId).toBe('s2')
    expect(store.activeSectionId).toBe('sec1')
  })

  // UX-AUDIT #52: the draft followed the run across chapters and moved a writer
  // who was editing elsewhere.
  describe('follows only while the writer has not moved', () => {
    it('leaves a writer who opened another scene where they are', () => {
      bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
      store.setActiveSection('sec2')
      store.setActiveSubsection('s3') // the writer goes to edit chapter 2
      bridge.finish('s1')
      bridge.begin({ sceneIndex: 1, subsectionId: 's2' })
      expect(store.activeSubsectionId).toBe('s3')
      expect(store.activeSectionId).toBe('sec2')
    })

    it('keeps streaming prose into the scene it no longer shows', () => {
      bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
      store.setActiveSubsection('s3')
      bridge.begin({ sceneIndex: 1, subsectionId: 's2' })
      bridge.push('s2', 'Still written.')
      bridge.finish('s2')
      expect(store.subsections[1].content).toBe('<p>Still written.</p>')
      expect(store.activeSubsectionId).toBe('s3')
    })

    it('counts a chapter or the root document as moving away', () => {
      bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
      store.setActiveSubsection(null) // chapter overview
      bridge.finish('s1')
      bridge.begin({ sceneIndex: 1, subsectionId: 's2' })
      expect(store.activeSubsectionId).toBeNull()
    })

    it('does not pull the writer back at the end of the run', () => {
      bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
      bridge.finish('s1')
      store.setActiveSubsection('s3')
      bridge.focusSubsection('s1') // the run's "show real prose" step
      expect(store.activeSubsectionId).toBe('s3')
    })

    it('still lands a writer who watched the run on real prose', () => {
      bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
      bridge.finish('s1')
      bridge.begin({ sceneIndex: 1, subsectionId: 's2' })
      bridge.finish('s2')
      bridge.focusSubsection('s1')
      expect(store.activeSubsectionId).toBe('s1')
    })

    it('follows again once the writer returns to the scene it placed', () => {
      bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
      store.setActiveSubsection('s3')
      store.setActiveSubsection('s1') // back again
      bridge.begin({ sceneIndex: 1, subsectionId: 's2' })
      bridge.finish('s1')
      expect(store.activeSubsectionId).toBe('s2')
    })

    it('stays on another in-flight scene the writer chose instead of jumping to the lowest', () => {
      bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
      bridge.begin({ sceneIndex: 1, subsectionId: 's2' })
      bridge.begin({ sceneIndex: 2, subsectionId: 's3' })
      store.setActiveSubsection('s3') // the writer watches scene 3 instead
      bridge.finish('s1')
      expect(store.activeSubsectionId).toBe('s3')
      // …and is followed from there: scene 3 ends, scene 2 is the one left.
      bridge.finish('s3')
      expect(store.activeSubsectionId).toBe('s2')
    })

    it('starts following again on the next run', () => {
      bridge.begin({ sceneIndex: 0, subsectionId: 's1' })
      store.setActiveSubsection('s3')
      bridge.reset()
      bridge.begin({ sceneIndex: 0, subsectionId: 's2' })
      expect(store.activeSubsectionId).toBe('s2')
    })
  })
})
