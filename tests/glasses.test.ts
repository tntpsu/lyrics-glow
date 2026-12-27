import { describe, expect, it } from 'vitest'
import {
  GLASSES_HINT_IDLE,
  GLASSES_HINT_IDLE_CONNECT,
  GLASSES_HINT_IDLE_CONNECT_SUB,
  GLASSES_HINT_IDLE_SPOTIFY,
  GLASSES_HINT_IDLE_SPOTIFY_SUB,
  GLASSES_HINT_PAUSED,
  GLASSES_HINT_PLAYING,
  GLASSES_MAX_LINES,
  GLASSES_SEPARATOR,
  GLASSES_WRAP_WIDTH_PX,
  clipGlassesLine,
  glassesControlHint,
  glassesHeaderLine,
  glassesHintToken,
  glassesIdleLines,
  glassesIdleMode,
  glassesLineFits,
  glassesLineWidthPx,
  primaryArtistName,
  renderGlassesText,
  wrapGlassesLines,
} from '../src/glasses'
import { parseLrc } from '../src/lrc'

const SYNCED = parseLrc(`[00:00.00] Line zero
[00:01.00] A very long lyric line that would wrap on the G2 panel if left unclipped
[00:02.00] Line two
[00:03.00] Line three`)

const WHITE_CHRISTMAS = parseLrc(`[00:10.53] I'm dreaming of a white Christmas
[00:21.85] Just like the ones I used to know
[00:30.44] Where the treetops glisten
[00:35.80] And children listen`)

function visualLines(text: string): string[] {
  return text.split('\n')
}

function lyricWords(text: string): string[] {
  return text.replace(/[▶❙]/g, ' ').split(/\s+/).map(w => w.trim()).filter(Boolean)
}

describe('glassesControlHint', () => {
  it('asks the wearer to load a song when idle', () => {
    expect(glassesControlHint(false, false)).toBe(GLASSES_HINT_IDLE)
    expect(glassesHintToken(false, false)).toBe('load')
  })

  it('asks the wearer to play Spotify when auto-detect is waiting', () => {
    expect(glassesIdleMode({ autoDetect: true, spotifyConnected: true })).toBe('spotify')
    expect(glassesControlHint(false, false, { autoDetect: true, spotifyConnected: true })).toBe(
      GLASSES_HINT_IDLE_SPOTIFY,
    )
    expect(glassesHintToken(false, false)).toBe('load')
  })

  it('asks the wearer to connect Spotify when auto-detect is on but disconnected', () => {
    expect(glassesIdleMode({ autoDetect: true, spotifyConnected: false })).toBe('connect')
    expect(glassesControlHint(false, false, { autoDetect: true, spotifyConnected: false })).toBe(
      GLASSES_HINT_IDLE_CONNECT,
    )
  })

  it('shows Tap: Pause while playing and Tap: Resume while paused', () => {
    expect(glassesControlHint(true, true)).toBe(GLASSES_HINT_PLAYING)
    expect(glassesControlHint(true, false)).toBe(GLASSES_HINT_PAUSED)
    expect(glassesHintToken(true, true)).toBe('pause')
    expect(glassesHintToken(true, false)).toBe('resume')
  })
})

describe('clipGlassesLine', () => {
  it('keeps short lines and ellipsizes long ones on a word boundary', () => {
    expect(clipGlassesLine('Hello')).toBe('Hello')
    const clipped = clipGlassesLine('A very long lyric line that would wrap on the G2 panel if left unclipped and then keep going well past the glasses width')
    expect(clipped.endsWith('…')).toBe(true)
    expect(clipped.includes(' ')).toBe(true)
    expect(glassesLineFits(clipped)).toBe(true)
    expect(clipped.endsWith('unclip…') || clipped.includes('unclip…')).toBe(false)
  })
})

describe('primaryArtistName', () => {
  it('keeps a single artist and takes the first Spotify credit', () => {
    expect(primaryArtistName('Bing Crosby')).toBe('Bing Crosby')
    expect(primaryArtistName('Simon & Garfunkel')).toBe('Simon & Garfunkel')
    expect(primaryArtistName('Bing Crosby,Ken Darby Singers,John Scott Trotter & His Orchestra')).toBe('Bing Crosby')
    expect(primaryArtistName('Bing Crosby, Ken Darby Singers')).toBe('Bing Crosby')
  })
})

describe('glassesHeaderLine', () => {
  it('puts the track title first and stays on one visual line', () => {
    const header = glassesHeaderLine(
      'Bing Crosby,Ken Darby Singers,John Scott Trotter & His Orchestra',
      'White Christmas - 1947 Version',
    )
    expect(header.startsWith('White Christmas')).toBe(true)
    expect(header).toContain('Bing Crosby')
    expect(header).not.toContain('Ken Darby')
    expect(header).not.toContain('John Scott')
    expect(glassesLineFits(header)).toBe(true)
    expect(glassesLineWidthPx(header)).toBeLessThanOrEqual(GLASSES_WRAP_WIDTH_PX)
  })
})

describe('wrapGlassesLines', () => {
  it('wraps long lyrics on word boundaries without dropping words', () => {
    const source = 'A very long lyric line that would wrap on the G2 panel if left unclipped'
    const wrapped = wrapGlassesLines(source, '▶ ', '  ')
    expect(wrapped.length).toBeGreaterThan(1)
    expect(wrapped[0]?.startsWith('▶ ')).toBe(true)
    for (const line of wrapped.slice(1)) expect(line.startsWith('  ')).toBe(true)
    for (const line of wrapped) expect(glassesLineFits(line)).toBe(true)
    expect(lyricWords(wrapped.join(' '))).toEqual(lyricWords(source))
    expect(wrapped.join(' ')).not.toContain('…')
  })
})

describe('renderGlassesText', () => {
  const idleInput = {
    song: null,
    playing: false,
    trackMs: 0,
    offsetMs: 0,
    lineBias: 0,
    durationMs: null,
  } as const

  function expectIdleFits(text: string): void {
    const lines = visualLines(text)
    expect(lines.length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
    for (const line of lines) {
      if (!line) continue
      expect(glassesLineFits(line) || line === GLASSES_SEPARATOR).toBe(true)
    }
  }

  it('renders the idle hint with no song loaded', () => {
    const text = renderGlassesText(idleInput)
    expect(text).toBe(['Lyrics Glow', '', GLASSES_HINT_IDLE].join('\n'))
    expectIdleFits(text)
  })

  it('tells the wearer to play Spotify when auto-detect is on and connected', () => {
    const text = renderGlassesText({
      ...idleInput,
      autoDetect: true,
      spotifyConnected: true,
    })
    expect(text).toContain('Lyrics Glow')
    expect(text).toContain(GLASSES_HINT_IDLE_SPOTIFY)
    expect(text).toContain(GLASSES_HINT_IDLE_SPOTIFY_SUB)
    expect(text).not.toContain(GLASSES_HINT_IDLE)
    expect(glassesIdleLines('spotify').join('\n')).toBe(text)
    expectIdleFits(text)
  })

  it('tells the wearer to connect Spotify when auto-detect is on but disconnected', () => {
    const text = renderGlassesText({
      ...idleInput,
      autoDetect: true,
      spotifyConnected: false,
    })
    expect(text).toContain('Lyrics Glow')
    expect(text).toContain(GLASSES_HINT_IDLE_CONNECT)
    expect(text).toContain(GLASSES_HINT_IDLE_CONNECT_SUB)
    expect(text).not.toContain(GLASSES_HINT_IDLE)
    expect(text).not.toContain(GLASSES_HINT_IDLE_SPOTIFY)
    expectIdleFits(text)
  })

  it('keeps karaoke hints after a song loads even if auto-detect is on', () => {
    const text = renderGlassesText({
      song: { artist: 'Fixture', track: 'Synced Song', lines: SYNCED, plainLyrics: null },
      playing: true,
      trackMs: 2_000,
      offsetMs: 0,
      lineBias: 0,
      durationMs: 8_000,
      autoDetect: true,
      spotifyConnected: true,
    })
    expect(text).toContain(GLASSES_HINT_PLAYING)
    expect(text).not.toContain(GLASSES_HINT_IDLE_SPOTIFY)
    expect(text).not.toContain(GLASSES_HINT_IDLE)
    expectIdleFits(text)
  })

  it('keeps the karaoke window and adds a paused hint', () => {
    const text = renderGlassesText({
      song: { artist: 'Fixture', track: 'Synced Song', lines: SYNCED, plainLyrics: null },
      playing: false,
      trackMs: 1_000,
      offsetMs: 0,
      lineBias: 0,
      durationMs: 8_000,
    })
    const lines = visualLines(text)
    expect(lines[0]).toContain('Synced Song')
    expect(lines[0]).toContain('Fixture')
    expect(lines[0]?.startsWith('Synced Song')).toBe(true)
    expect(lines.some(l => l.startsWith('▶ '))).toBe(true)
    expect(text).toContain(GLASSES_HINT_PAUSED)
    expect(text).not.toContain(GLASSES_HINT_PLAYING)
    expect(lines.length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
    for (const line of lines) expect(glassesLineFits(line) || line === GLASSES_SEPARATOR).toBe(true)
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
    expect(visualLines(text).length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
  })

  it('shows the full White Christmas line with no mid-word cutoff', () => {
    const text = renderGlassesText({
      song: {
        artist: 'Bing Crosby,Ken Darby Singers,John Scott Trotter & His Orchestra',
        track: 'White Christmas - 1947 Version',
        lines: WHITE_CHRISTMAS,
        plainLyrics: null,
      },
      playing: true,
      trackMs: 15_000,
      offsetMs: 0,
      lineBias: 0,
      durationMs: 184_000,
    })
    const lines = visualLines(text)
    expect(lines[0]).toBe('White Christmas - 1947 Version — Bing Crosby')
    expect(text).toContain("I'm dreaming of a white Christmas")
    expect(text).toContain('Just like the ones I used to know')
    expect(text).not.toContain('Christm…')
    expect(text).not.toContain('kn…')
    expect(text).toMatch(/0:15 \/ 3:04/)
    expect(text).toContain(GLASSES_HINT_PLAYING)
    expect(lines.length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
    const footer = lines[lines.length - 1] ?? ''
    expect(footer).toContain('0:15 / 3:04')
    expect(footer).toContain(GLASSES_HINT_PLAYING)
    expect(lines[lines.length - 2]).toBe('')
    for (const line of lines) {
      if (!line) continue
      expect(glassesLineFits(line) || line === GLASSES_SEPARATOR).toBe(true)
    }
  })

  it('wraps a long active lyric across visual lines and keeps every word', () => {
    const long = 'A very long lyric line that would wrap on the G2 panel if left unclipped and still keep every word visible'
    const linesLrc = parseLrc(`[00:00.00] Short previous
[00:01.00] ${long}
[00:02.00] Upcoming line stays complete
[00:03.00] Second upcoming line stays complete too`)
    const text = renderGlassesText({
      song: { artist: 'Fixture', track: 'Long Line', lines: linesLrc, plainLyrics: null },
      playing: true,
      trackMs: 1_000,
      offsetMs: 0,
      lineBias: 0,
      durationMs: 8_000,
    })
    const rendered = visualLines(text)
    expect(rendered.length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
    expect(text).not.toMatch(/unclip…/)
    for (const word of long.split(' ')) expect(text).toContain(word)
    const activeIndex = rendered.findIndex(line => line.startsWith('▶ '))
    expect(activeIndex).toBeGreaterThan(0)
    expect(rendered[activeIndex + 1]?.startsWith('  ')).toBe(true)
    for (const line of rendered) {
      if (!line) continue
      expect(glassesLineFits(line) || line === GLASSES_SEPARATOR).toBe(true)
    }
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
    expect(visualLines(text).length).toBeLessThanOrEqual(GLASSES_MAX_LINES)
  })
})
