export interface NavItem {
  label: string
  /** Panel id understood by `AppShell.handleSidebarNav`. */
  panel: string
  icon: string
  /** Extra words the command palette should match on, beyond the label. */
  keywords?: string[]
  /**
   * When set, the visible label comes from the active workspace's terminology
   * (`projectStore.terminology[termKey]`), so a novel shows "Chapters" where a
   * screenplay shows "Scenes". `label` stays as the fallback and search key.
   */
  termKey?: 'sections' | 'subsections' | 'bible'
}

/** The label to show for an item under a given terminology. */
export function navItemLabel(item: NavItem, terminology?: Record<string, string> | null): string {
  if (item.termKey && terminology?.[item.termKey]) return terminology[item.termKey]
  return item.label
}

export interface NavGroup {
  label: string
  items: NavItem[]
}

/**
 * The workspace panels, grouped by what the writer is doing rather than by
 * panel type.
 *
 * Shared by the sidebar and the command palette so a panel cannot be renamed,
 * reordered or added in one and quietly go missing from the other.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Write',
    items: [
      {
        label: 'Generator',
        panel: 'story-generator',
        icon: 'sparkles',
        keywords: ['draft', 'scene', 'chapter', 'ai', 'spark']
      },
      {
        label: 'Agents',
        panel: 'orchestration',
        icon: 'workflow',
        keywords: ['orchestration', 'langgraph', 'writer', 'critic', 'editor', 'lanes', 'placement']
      },
      {
        label: 'Polish',
        panel: 'polish',
        icon: 'brush',
        keywords: ['prose', 'revise', 'critique', 'pacing']
      },
      {
        label: 'What If',
        panel: 'whatif',
        icon: 'shuffle',
        keywords: ['branch', 'alternate', 'ripple']
      },
      {
        label: 'Voice Lab',
        panel: 'voice-lab',
        icon: 'message-square',
        keywords: ['style', 'author', 'tone']
      },
      {
        label: 'Writing Rules',
        panel: 'writing-rules',
        icon: 'shield-check',
        keywords: ['rules', 'style', 'constraints', 'expression', 'preview', 'voice', 'quality']
      },
      {
        label: 'Evidence',
        panel: 'evidence',
        icon: 'clipboard-list',
        keywords: ['findings', 'analysis', 'provenance', 'source', 'book', 'evidence']
      }
    ]
  },
  {
    label: 'Structure',
    items: [
      {
        label: 'Sections',
        panel: 'sections',
        icon: 'book-marked',
        // Outline was a second nav item over the same tree; it is now a view
        // inside this panel, so its old words still find it in the palette.
        keywords: [
          'chapters',
          'scenes',
          'volumes',
          'sections',
          'structure',
          'outline',
          'beats',
          'summary'
        ],
        termKey: 'sections'
      },
      { label: 'Canvas', panel: 'canvas', icon: 'palette', keywords: ['board', 'storyboard'] },
      {
        label: 'Consistency',
        panel: 'consistency',
        icon: 'clipboard-check',
        keywords: ['continuity', 'contradiction']
      },
      {
        label: 'Beta Reader',
        panel: 'beta-reader',
        icon: 'eye',
        keywords: ['feedback', 'review']
      },
      {
        label: 'Related',
        panel: 'related',
        icon: 'link',
        keywords: ['similar', 'semantic', 'connections', 'neighbours']
      }
    ]
  },
  {
    label: 'World',
    items: [
      {
        label: 'Story Bible',
        panel: 'story-bible',
        icon: 'book-open',
        keywords: ['characters', 'locations', 'plot threads', 'entities', 'bible'],
        termKey: 'bible'
      },
      { label: 'Network', panel: 'network', icon: 'network', keywords: ['graph', 'relationships'] },
      { label: 'Timeline', panel: 'timeline', icon: 'clock', keywords: ['chronology', 'events'] },
      { label: 'Story Shape', panel: 'story-shape', icon: 'activity', keywords: ['arc', 'tension'] }
    ]
  }
]

/** Pinned below the grouped panels — tools rather than writing surfaces. */
export const SYSTEM_ITEMS: NavItem[] = [
  {
    label: 'Status',
    panel: 'status',
    icon: 'activity',
    keywords: ['diagnostic', 'hub', 'health', 'runs', 'queue', 'budget', 'review']
  },
  {
    label: 'Knowledge',
    panel: 'knowledge',
    icon: 'database',
    keywords: ['kb', 'sources', 'retrieval', 'recall', 'trace', 'index', 'archive']
  },
  { label: 'Costs', panel: 'cost-dashboard', icon: 'dollar-sign', keywords: ['spend', 'tokens'] },
  { label: 'Research', panel: 'research', icon: 'search', keywords: ['notes', 'sources'] },
  { label: 'Archive', panel: 'archive', icon: 'archive', keywords: ['history', 'snapshots'] },
  {
    label: 'Review study',
    panel: 'human-review',
    icon: 'clipboard-list',
    keywords: ['human', 'labels', 'pilot', 'rubric', 'calibration', 'research', 'agreement']
  },
  { label: 'Settings', panel: 'settings', icon: 'settings', keywords: ['preferences', 'project'] }
]
