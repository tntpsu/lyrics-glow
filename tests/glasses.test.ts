import { describe, expect, it } from 'vitest'
import {
  GLASSES_HINT_IDLE,
  GLASSES_HINT_PAUSED,
  GLASSES_HINT_PLAYING,
  GLASSES_LINE_MAX,
  GLASSES_MAX_LINES,
  clipGlassesLine,
  glassesControlHint,
  glassesHintToken,
  renderGlassesText,
} from '../src/glasses'
import { parseLrc } from '../src/lrc'

const SYNCED = parseLrc(`[00:00.00] Line zero
[00:01.00] A very long lyric line that would wrap on the G2 panel if left unclipped
[00:02.00] Line two
[00:03.00] Line three`)

describe('glassesControlHint', () => {
  it('asks the wearer to load a song when idle', () => {
    expect(glassesControlHint(false, false)).toBe(GLASSES_HINT_IDLE)
    expect(glassesHintToken(false, false)).toBe('load')
  })

  it('shows Tap: Pause while playing and Tap: Resume while paused', () => {
    expect(glassesControlHint(true, true)).toBe(GLASSES_HINT_PLAYING)
    expect(glassesControlHint(true, false)).toBe(GLASSES_HINT_PAUSED)
    expect(glassesHintToken(true, true)).toBe('pause')
    expect(glassesHintToken(true, false)).toBe('resume')
  })
})

describe('clipGlassesLine', () => {
  it('keeps short lines and ellipsizes long ones', () => {
    expect(clipGlassesLine('Hello')).toBe('Hello')
    const clipped = clipGlassesLine('A very long lyric line that would wrap on the G2 panel if left unclipped')
    expect(clipped.endsWith('…')).toBe(true)
    expect(clipped.length).toBe(GLASSES_LINE_MAX)
  })
})

describe('renderGlassesText', () => {
  it('renders the idle hint with no song loaded', () => {
    const text = renderGlassesText({
      song: null,
      playing: false,
      trackMs: 0,
      offsetMs: 0,
      lineBias: 0,
      durationMs: null,
    })
    expect(text).toContain('Lyrics Glow')
    expect(text).toContain(GLASSES_HINT_IDLE)
    expect(text.split('\n').length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
  })

  it('keeps the 3-line karaoke window and adds a paused hint', () => {
    const text = renderGlassesText({
      song: { artist: 'Fixture', track: 'Synced Song', lines: SYNCED, plainLyrics: null },
      playing: false,
      trackMs: 1_000,
      offsetMs: 0,
      lineBias: 0,
      durationMs: 8_000,
    })
    const lines = text.split('\n')
    expect(lines[0]).toContain('Fixture')
    expect(lines.some(l => l.startsWith('▶ '))).toBe(true)
    expect(text).toContain(GLASSES_HINT_PAUSED)
    expect(text).not.toContain(GLASSES_HINT_PLAYING)
    expect(lines.length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(GLASSES_LINE_MAX)
  })

  it('switches the karaoke hint to Tap: Pause while playing', () => {
    const text = renderGlassesText({
      song: { artist: 'Fixture', track: 'Synced Song', lines: SYNCED, plainLyrics: null },
      playing: true,
      trackMs: 2_000,
      offsetMs: 0,
      lineBias: 0,
      durationMs: 8_000,
    })
    expect(text).toContain(GLASSES_HINT_PLAYING)
    expect(text).toContain('▶ Line two')
    expect(text.split('\n').length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
  })

  it('adds a control hint to the plain-lyrics fallback without overflowing', () => {
    const text = renderGlassesText({
      song: {
        artist: 'Fixture',
        track: 'Plain Song',
        lines: [],
        plainLyrics: 'One\nTwo\nThree\nFour\nFive\nSix\nSeven',
      },
      playing: false,
      trackMs: 0,
      offsetMs: 0,
      lineBias: 0,
      durationMs: null,
    })
    expect(text).toContain('(no time-synced lyrics found)')
    expect(text).toContain(GLASSES_HINT_PAUSED)
    expect(text).not.toContain('Seven')
    expect(text.split('\n').length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
  })
})
