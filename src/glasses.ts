// Glasses text layout for the 576×288 G2 display.
// Pure string rendering so unit tests can pin idle / playing / paused hints
// and keep the 3-line karaoke window from wrapping off the panel.

import { lineWindow, lyricClockMs, pickLineIndex, type LrcLine } from './lrc'

/** Conservative single-line budget after container padding on the G2 panel. */
export const GLASSES_LINE_MAX = 34
export const GLASSES_MAX_LINES = 9
export const GLASSES_SEPARATOR = '───────────────────────────'

export const GLASSES_HINT_IDLE = 'Load a song on phone'
export const GLASSES_HINT_PLAYING = 'Tap: Pause · Hold: Sync'
export const GLASSES_HINT_PAUSED = 'Tap: Resume · Hold: Sync'

export interface GlassesSongView {
  artist: string
  track: string
  lines: readonly LrcLine[]
  plainLyrics: string | null
}

export interface GlassesRenderInput {
  song: GlassesSongView | null
  playing: boolean
  trackMs: number
  offsetMs: number
  lineBias: number
  durationMs: number | null
}

export function clipGlassesLine(text: string, max = GLASSES_LINE_MAX): string {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (trimmed.length <= max) return trimmed
  if (max <= 1) return '…'
  return `${trimmed.slice(0, max - 1)}…`
}

export function glassesControlHint(loaded: boolean, playing: boolean): string {
  if (!loaded) return GLASSES_HINT_IDLE
  return playing ? GLASSES_HINT_PLAYING : GLASSES_HINT_PAUSED
}

export function glassesHintToken(loaded: boolean, playing: boolean): 'load' | 'pause' | 'resume' {
  if (!loaded) return 'load'
  return playing ? 'pause' : 'resume'
}

function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const mm = Math.floor(s / 60)
  const ss = (s % 60).toString().padStart(2, '0')
  return `${mm}:${ss}`
}

function headerLine(artist: string, track: string): string {
  const headerArtist = artist || '(unknown artist)'
  const headerTrack = track || '(unknown track)'
  return clipGlassesLine(`${headerArtist} — ${headerTrack}`)
}

function karaokeLines(input: GlassesRenderInput, song: GlassesSongView): string[] {
  const t = lyricClockMs(input.trackMs, input.offsetMs)
  const baseIdx = pickLineIndex(song.lines, t)
  const idx = Math.max(-1, Math.min(song.lines.length - 1, baseIdx + input.lineBias))
  const window = lineWindow(song.lines, idx, 1, 2)
  const [prev, current, next1, next2] = window
  const tot = input.durationMs && input.durationMs > 0
    ? input.durationMs
    : (song.lines[song.lines.length - 1]?.timeMs ?? 0)
  const tag = input.playing ? '▶' : '❙❙'
  return [
    headerLine(song.artist, song.track),
    GLASSES_SEPARATOR,
    clipGlassesLine(prev?.text || ' ') || ' ',
    `▶ ${clipGlassesLine(current?.text || ' ', GLASSES_LINE_MAX - 2) || ' '}`,
    `  ${clipGlassesLine(next1?.text || ' ', GLASSES_LINE_MAX - 2) || ' '}`,
    `  ${clipGlassesLine(next2?.text || ' ', GLASSES_LINE_MAX - 2) || ' '}`,
    glassesControlHint(true, input.playing),
    `${tag} ${formatClock(Math.max(0, t))} / ${formatClock(tot)}`,
  ]
}

function plainLines(song: GlassesSongView, playing: boolean): string[] {
  const lines = [
    headerLine(song.artist, song.track),
    GLASSES_SEPARATOR,
    '(no time-synced lyrics found)',
  ]
  if (song.plainLyrics) {
    // Leave room for the control hint so the 576×288 panel does not clip.
    for (const raw of song.plainLyrics.split('\n').slice(0, 5)) {
      lines.push(clipGlassesLine(raw) || ' ')
    }
  }
  lines.push(glassesControlHint(true, playing))
  return lines
}

export function renderGlassesText(input: GlassesRenderInput): string {
  if (!input.song) {
    return ['Lyrics Glow', '', GLASSES_HINT_IDLE].join('\n')
  }
  const lines = input.song.lines.length === 0
    ? plainLines(input.song, input.playing)
    : karaokeLines(input, input.song)
  return lines.slice(0, GLASSES_MAX_LINES).join('\n')
}
