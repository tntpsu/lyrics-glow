// Glasses text layout for the 576×288 G2 display.
// Pure string rendering so unit tests can pin idle / playing / paused hints
// and keep karaoke wrapping inside the panel without mid-word cutoffs.

import { getTextWidth } from '@evenrealities/pretext'
import { lineWindow, lyricClockMs, pickLineIndex, type LrcLine } from './lrc'

/** Full-screen G2 text container used by `src/even.ts`. */
export const GLASSES_PANEL_WIDTH_PX = 576
export const GLASSES_PANEL_HEIGHT_PX = 288
export const GLASSES_PADDING_PX = 6
export const GLASSES_LINE_HEIGHT_PX = 27
/** Firmware wrap can round a few pixels differently from pretext. */
export const GLASSES_WRAP_SAFETY_PX = 6

export const GLASSES_INNER_WIDTH_PX =
  GLASSES_PANEL_WIDTH_PX - 2 * GLASSES_PADDING_PX
export const GLASSES_INNER_HEIGHT_PX =
  GLASSES_PANEL_HEIGHT_PX - 2 * GLASSES_PADDING_PX
export const GLASSES_WRAP_WIDTH_PX = GLASSES_INNER_WIDTH_PX - GLASSES_WRAP_SAFETY_PX
export const GLASSES_MAX_LINES = Math.floor(GLASSES_INNER_HEIGHT_PX / GLASSES_LINE_HEIGHT_PX)

/**
 * Approximate English character capacity of one G2 line. The firmware font is
 * proportional, so layout uses pixel width; this constant is only a coarse
 * budget for callers that still think in characters.
 */
export const GLASSES_LINE_MAX = 58

export const GLASSES_HINT_IDLE = 'Load a song on phone'
export const GLASSES_HINT_IDLE_SPOTIFY = 'Play a song on Spotify'
export const GLASSES_HINT_IDLE_SPOTIFY_SUB = 'Lyrics will appear automatically'
export const GLASSES_HINT_IDLE_CONNECT = 'Connect Spotify on phone'
export const GLASSES_HINT_IDLE_CONNECT_SUB = 'to auto-load lyrics'
export const GLASSES_HINT_PLAYING = 'Tap: Pause · Hold: Sync'
export const GLASSES_HINT_PAUSED = 'Tap: Resume · Hold: Sync'

/** Idle copy depends on whether Spotify auto-detect is waiting for a track. */
export type GlassesIdleMode = 'load' | 'spotify' | 'connect'

export interface GlassesIdleState {
  autoDetect?: boolean
  spotifyConnected?: boolean
}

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
  autoDetect?: boolean
  spotifyConnected?: boolean
}

export function glassesLineWidthPx(text: string): number {
  return getTextWidth(text)
}

export function glassesLineFits(text: string, maxPx = GLASSES_WRAP_WIDTH_PX): boolean {
  return glassesLineWidthPx(text) <= maxPx
}

function normalizeLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function clipCharsToWidth(text: string, maxPx: number): string {
  if (glassesLineFits(text, maxPx) || maxPx <= 0) return glassesLineFits(text, maxPx) ? text : ''
  let out = ''
  for (const ch of text) {
    if (!glassesLineFits(out + ch, maxPx)) break
    out += ch
  }
  return out
}

/** Single-line clip on a word boundary. Never splits a word unless the word itself is wider than the line. */
export function clipGlassesLine(text: string, maxPx = GLASSES_WRAP_WIDTH_PX): string {
  const trimmed = normalizeLine(text)
  if (!trimmed) return ''
  if (glassesLineFits(trimmed, maxPx)) return trimmed
  const ellipsis = '…'
  const ellipsisPx = glassesLineWidthPx(ellipsis)
  const budget = Math.max(0, maxPx - ellipsisPx)
  const words = trimmed.split(' ')
  let kept = ''
  for (const word of words) {
    const candidate = kept ? `${kept} ${word}` : word
    if (glassesLineFits(candidate, budget)) {
      kept = candidate
      continue
    }
    break
  }
  if (!kept) kept = clipCharsToWidth(words[0] ?? trimmed, budget)
  return kept ? `${kept}${ellipsis}` : ellipsis
}

function wrapWords(text: string, firstMaxPx: number, contMaxPx: number): string[] {
  const trimmed = normalizeLine(text)
  if (!trimmed) return ['']
  const words = trimmed.split(' ')
  const lines: string[] = []
  let current = ''
  let budget = firstMaxPx

  const pushCurrent = () => {
    if (current) lines.push(current)
    current = ''
    budget = contMaxPx
  }

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word
    if (glassesLineFits(candidate, budget)) {
      current = candidate
      continue
    }
    if (current) pushCurrent()
    if (glassesLineFits(word, budget)) {
      current = word
      continue
    }
    let rest = word
    while (rest) {
      const chunk = clipCharsToWidth(rest, budget)
      if (!chunk) {
        lines.push(rest[0] ?? '')
        rest = rest.slice(1)
      } else {
        lines.push(chunk)
        rest = rest.slice(chunk.length)
      }
      budget = contMaxPx
    }
  }
  if (current) lines.push(current)
  return lines.length > 0 ? lines : ['']
}

function fitPrefixedLine(prefix: string, body: string, maxPx: number): string {
  const line = `${prefix}${body}`
  if (glassesLineFits(line, maxPx)) return line
  const prefixPx = glassesLineWidthPx(prefix)
  return `${prefix}${clipCharsToWidth(body, Math.max(0, maxPx - prefixPx))}`
}

/** Word-wrap `text` under a first-line prefix, indenting continuation lines. */
export function wrapGlassesLines(
  text: string,
  firstPrefix = '',
  contPrefix = firstPrefix,
  maxPx = GLASSES_WRAP_WIDTH_PX,
): string[] {
  const firstBudget = Math.max(1, maxPx - glassesLineWidthPx(firstPrefix))
  const contBudget = Math.max(1, maxPx - glassesLineWidthPx(contPrefix))
  return wrapWords(text, firstBudget, contBudget).map((body, index) => {
    const prefix = index === 0 ? firstPrefix : contPrefix
    return fitPrefixedLine(prefix, body, maxPx)
  })
}

export function glassesIdleMode(state: GlassesIdleState = {}): GlassesIdleMode {
  if (!state.autoDetect) return 'load'
  return state.spotifyConnected ? 'spotify' : 'connect'
}

export function glassesIdleHint(mode: GlassesIdleMode = 'load'): string {
  if (mode === 'spotify') return GLASSES_HINT_IDLE_SPOTIFY
  if (mode === 'connect') return GLASSES_HINT_IDLE_CONNECT
  return GLASSES_HINT_IDLE
}

export function glassesIdleLines(mode: GlassesIdleMode = 'load'): string[] {
  const lines = ['Lyrics Glow', '']
  if (mode === 'spotify') {
    lines.push(...wrapGlassesLines(GLASSES_HINT_IDLE_SPOTIFY))
    lines.push(...wrapGlassesLines(GLASSES_HINT_IDLE_SPOTIFY_SUB))
    return lines
  }
  if (mode === 'connect') {
    lines.push(...wrapGlassesLines(GLASSES_HINT_IDLE_CONNECT))
    lines.push(...wrapGlassesLines(GLASSES_HINT_IDLE_CONNECT_SUB))
    return lines
  }
  lines.push(...wrapGlassesLines(GLASSES_HINT_IDLE))
  return lines
}

export function glassesControlHint(
  loaded: boolean,
  playing: boolean,
  idle: GlassesIdleState = {},
): string {
  if (!loaded) return glassesIdleHint(glassesIdleMode(idle))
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

/** First credited artist from a Spotify/LRCLIB comma-separated list. */
export function primaryArtistName(artist: string): string {
  const trimmed = artist.trim()
  if (!trimmed) return ''
  return trimmed.split(',')[0]?.trim() || trimmed
}

export function glassesHeaderLine(artist: string, track: string): string {
  const headerTrack = track.trim() || '(unknown track)'
  const headerArtist = primaryArtistName(artist) || '(unknown artist)'
  return clipGlassesLine(`${headerTrack} — ${headerArtist}`)
}

export function glassesSeparatorLine(): string {
  let line = ''
  while (glassesLineFits(`${line}─`, GLASSES_INNER_WIDTH_PX)) line += '─'
  return line || '─'
}

export const GLASSES_SEPARATOR = glassesSeparatorLine()

function footerLine(playing: boolean, elapsedMs: number, durationMs: number): string {
  const tag = playing ? '▶' : '❙❙'
  const clock = `${tag} ${formatClock(Math.max(0, elapsedMs))} / ${formatClock(durationMs)}`
  const hint = glassesControlHint(true, playing)
  const combined = `${clock} · ${hint}`
  if (glassesLineFits(combined)) return combined
  return clipGlassesLine(combined)
}

function takeFittingBlock(block: string[], remaining: number): string[] | null {
  if (block.length === 0) return []
  if (block.length > remaining) return null
  return block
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

  const header = glassesHeaderLine(song.artist, song.track)
  const footer = footerLine(input.playing, Math.max(0, t), tot)
  const reserved = 3 // header + separator + footer
  let lyricBudget = Math.max(1, GLASSES_MAX_LINES - reserved)

  const currentLines = wrapGlassesLines(current?.text || ' ', '▶ ', '  ')
  const next1Lines = wrapGlassesLines(next1?.text || '', '  ', '  ').filter(line => line.trim())
  const next2Lines = wrapGlassesLines(next2?.text || '', '  ', '  ').filter(line => line.trim())
  const prevLines = wrapGlassesLines(prev?.text || '', '', '').filter(line => line.trim())

  const body: string[] = []
  // Keep the entire active lyric, even if it needs more than the usual 2–3 wraps.
  const active = currentLines
  body.push(...active)
  lyricBudget -= active.length

  const upcoming1 = takeFittingBlock(next1Lines, lyricBudget)
  if (upcoming1) {
    body.push(...upcoming1)
    lyricBudget -= upcoming1.length
    const upcoming2 = takeFittingBlock(next2Lines, lyricBudget)
    if (upcoming2) {
      body.push(...upcoming2)
      lyricBudget -= upcoming2.length
    }
  }

  const previous = takeFittingBlock(prevLines, lyricBudget)
  if (previous && previous.length > 0) {
    body.unshift(...previous)
    lyricBudget -= previous.length
  }

  const lines = [header, GLASSES_SEPARATOR, ...body]
  if (lyricBudget > 0) lines.push('')
  lines.push(footer)
  return lines
}

function plainLines(song: GlassesSongView, playing: boolean): string[] {
  const header = glassesHeaderLine(song.artist, song.track)
  const footer = glassesControlHint(true, playing)
  const lines = [
    header,
    GLASSES_SEPARATOR,
    '(no time-synced lyrics found)',
  ]
  let remaining = GLASSES_MAX_LINES - lines.length - 1
  if (song.plainLyrics) {
    for (const raw of song.plainLyrics.split('\n')) {
      if (remaining <= 0) break
      const wrapped = wrapGlassesLines(raw)
      if (wrapped.length === 1 && !wrapped[0]?.trim()) continue
      if (wrapped.length > remaining) break
      lines.push(...wrapped)
      remaining -= wrapped.length
    }
  }
  lines.push(footer)
  return lines
}

export function renderGlassesText(input: GlassesRenderInput): string {
  if (!input.song) {
    return glassesIdleLines(glassesIdleMode(input)).slice(0, GLASSES_MAX_LINES).join('\n')
  }
  const lines = input.song.lines.length === 0
    ? plainLines(input.song, input.playing)
    : karaokeLines(input, input.song)
  return lines.slice(0, GLASSES_MAX_LINES).join('\n')
}
