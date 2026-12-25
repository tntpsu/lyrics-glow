// Auto-detect helpers shared by the phone UI and the poll loop.
// Kept free of DOM/network so unit tests can pin the enable rules and
// the failed-lookup retry window.

/** After a failed LRCLIB lookup on track change, wait this long before retrying. */
export const LOOKUP_RETRY_MS = 8_000

/** Auto-detect can run from Spotify OAuth alone, or from a phils-bridge URL. */
export function canEnableAutoDetect(spotifyConnected: boolean, bridgeUrl: string): boolean {
  return spotifyConnected || bridgeUrl.trim().length > 0
}

/**
 * Whether the poller should call LRCLIB for `key`.
 * - Skip if this track already loaded successfully.
 * - Skip if the same track failed recently (avoids hammering LRCLIB every poll).
 * - Allow a different track immediately, even during another track's cooldown.
 */
export function shouldAttemptLookup(
  key: string,
  lastLoadedKey: string,
  failedKey: string,
  failedAtMs: number,
  nowMs: number,
  retryMs: number = LOOKUP_RETRY_MS,
): boolean {
  if (!key || key === lastLoadedKey) return false
  if (key === failedKey && nowMs - failedAtMs < retryMs) return false
  return true
}

/** Drop overlapping polls and ignore stale responses after invalidate(). */
export function createPollGuard(): {
  tryBegin: () => number | null
  isCurrent: (seq: number) => boolean
  end: (seq: number) => void
  invalidate: () => void
} {
  let inFlight = false
  let seq = 0
  return {
    tryBegin(): number | null {
      if (inFlight) return null
      inFlight = true
      seq += 1
      return seq
    },
    isCurrent(s: number): boolean {
      return s === seq
    },
    end(s: number): void {
      if (s === seq) inFlight = false
    },
    invalidate(): void {
      seq += 1
      inFlight = false
    },
  }
}
