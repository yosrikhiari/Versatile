/**
 * Cross-tab run lock (P1.6).
 *
 * Prevents duplicate active generation runs for the same project across tabs.
 * Uses Web Locks API when available; falls back to a best-effort in-memory
 * guard (single-tab) when unavailable.
 *
 * The lock is held while a run is actively owned by this tab (including
 * paused-in-memory). It is released on stop/complete/error/reset. A cold
 * resume from another tab acquires the lock before rebuilding state.
 */

export interface RunLockHandle {
  release: () => void
  readonly acquired: boolean
  readonly ownerId: string
}

const TAB_ID =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

const heldReleasers = new Map<string, () => void>()

function lockName(projectId: string | number): string {
  return `versatile-generation-run:${String(projectId)}`
}

export function getRunLockTabId(): string {
  return TAB_ID
}

export function isRunLockHeldLocally(projectId: string | number): boolean {
  return heldReleasers.has(String(projectId))
}

/**
 * Try to acquire the per-project run lock. Returns a handle with
 * `acquired=false` when another tab owns the lock.
 */
export async function acquireRunLock(projectId: string | number): Promise<RunLockHandle> {
  const key = String(projectId)
  if (heldReleasers.has(key)) {
    return { acquired: true, ownerId: TAB_ID, release: () => releaseRunLock(projectId) }
  }

  const name = lockName(projectId)

  if (
    typeof navigator !== 'undefined' &&
    navigator.locks &&
    typeof navigator.locks.request === 'function'
  ) {
    return acquireWebLock(name, key)
  }

  // Fallback: single-tab environment (tests/SSR). Treat as acquired.
  heldReleasers.set(key, () => {
    heldReleasers.delete(key)
  })
  return { acquired: true, ownerId: TAB_ID, release: () => releaseRunLock(projectId) }
}

function acquireWebLock(name: string, key: string): Promise<RunLockHandle> {
  return new Promise<RunLockHandle>((resolveAcquire) => {
    let releaseInner: (() => void) | null = null
    const innerReleased = new Promise<void>((resolveInner) => {
      releaseInner = resolveInner
    })

    let settled = false

    navigator.locks
      .request(name, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          if (!settled) {
            settled = true
            resolveAcquire({
              acquired: false,
              ownerId: '',
              release: () => {}
            })
          }
          return
        }

        heldReleasers.set(key, () => {
          if (releaseInner) {
            const r = releaseInner
            releaseInner = null
            r()
          }
          heldReleasers.delete(key)
        })

        if (!settled) {
          settled = true
          resolveAcquire({
            acquired: true,
            ownerId: TAB_ID,
            release: () => releaseRunLock(key)
          })
        }

        await innerReleased
      })
      .catch(() => {
        if (!settled) {
          settled = true
          // If the locks API errors, fail open to avoid bricking generation;
          // duplicate-run protection is best-effort in that case.
          heldReleasers.set(key, () => heldReleasers.delete(key))
          resolveAcquire({ acquired: true, ownerId: TAB_ID, release: () => releaseRunLock(key) })
        }
      })
  })
}

export function releaseRunLock(projectId: string | number): void {
  const key = String(projectId)
  const release = heldReleasers.get(key)
  if (release) release()
}

export function releaseAllRunLocks(): void {
  for (const key of Array.from(heldReleasers.keys())) {
    releaseRunLock(key)
  }
}
