// Shared currently-playing track shape used by Spotify auto-detect.

export interface NowPlayingTrack {
  /** True if a track is actively playing right now. */
  playing: boolean
  track?: string
  artist?: string
  album?: string
  /** "Spotify" — informational only. */
  source?: string
  /** Current playback position in milliseconds, when the player reports it. */
  positionMs?: number | null
  /** Total track duration in milliseconds, when known. */
  durationMs?: number | null
  /** ISO timestamp when this snapshot was captured. */
  fetchedAt?: string
}

/** Stable identity string for a (track, artist) pair so a poller can detect
 *  track changes cheaply without comparing all fields. */
export function trackKey(t: NowPlayingTrack): string {
  if (!t.playing) return ''
  return `${(t.track ?? '').toLowerCase()}|${(t.artist ?? '').toLowerCase()}`
}
