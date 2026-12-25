// Unit tests for the LRCLIB client. Mocks fetch to avoid hitting the
// real network — verifies request shape and result-tag mapping.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchLyrics,
  getLrclibBase,
  LRCLIB_NETWORK_MESSAGE,
  LRCLIB_RATE_LIMIT_MESSAGE,
  LRCLIB_TIMEOUT_MESSAGE,
  pickSearchHit,
  setLrclibBase,
  setLrclibTimeoutMs,
} from '../src/lrclib'

const ORIGINAL_FETCH = globalThis.fetch

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH
  setLrclibBase('')
  setLrclibTimeoutMs(8_000)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('fetchLyrics', () => {
  it('returns not-found when artist or track is blank', async () => {
    const r1 = await fetchLyrics({ artistName: '', trackName: 'foo' })
    const r2 = await fetchLyrics({ artistName: 'foo', trackName: '   ' })
    expect(r1.ok).toBe(false)
    expect(r2.ok).toBe(false)
    if (!r1.ok) expect(r1.status).toBe('not-found')
    if (!r2.ok) expect(r2.status).toBe('not-found')
  })

  it('builds the correct query string and parses ok response', async () => {
    const fetchSpy = vi.fn(async (url: string) => {
      expect(url).toContain('https://lrclib.net/api/get?')
      expect(url).toContain('artist_name=Queen')
      expect(url).toContain('track_name=Bohemian+Rhapsody')
      return new Response(
        JSON.stringify({
          id: 12345,
          trackName: 'Bohemian Rhapsody',
          artistName: 'Queen',
          duration: 354,
          syncedLyrics: '[00:00.10] Is this the real life?',
          plainLyrics: 'Is this the real life?',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    globalThis.fetch = fetchSpy as unknown as typeof fetch
    const r = await fetchLyrics({ artistName: 'Queen', trackName: 'Bohemian Rhapsody' })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.track.id).toBe(12345)
      expect(r.track.syncedLyrics).toContain('Is this the real life?')
      expect(r.track.duration).toBe(354)
    }
  })

  it('passes optional album and duration hints when supplied', async () => {
    let capturedUrl = ''
    globalThis.fetch = vi.fn(async (url: string) => {
      capturedUrl = url
      return new Response(JSON.stringify({ trackName: 't', artistName: 'a' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    await fetchLyrics({
      artistName: 'a',
      trackName: 't',
      albumName: 'A Night at the Opera',
      duration: 354,
    })
    expect(capturedUrl).toContain('album_name=A+Night+at+the+Opera')
    expect(capturedUrl).toContain('duration=354')
  })

  it('falls back to /api/search when /api/get returns 404', async () => {
    const urls: string[] = []
    globalThis.fetch = vi.fn(async (url: string) => {
      urls.push(url)
      if (url.includes('/api/get?')) return new Response('', { status: 404 })
      return new Response(JSON.stringify([
        {
          id: 9,
          trackName: 'Search Song',
          artistName: 'Fixture',
          duration: 8,
          syncedLyrics: '[00:00.00] Found via search',
          plainLyrics: 'Found via search',
        },
      ]), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch
    const r = await fetchLyrics({
      artistName: 'Fixture',
      trackName: 'Search Song',
      albumName: 'Fixture Album',
      duration: 8,
    })
    expect(urls[0]).toContain('/api/get?')
    expect(urls[1]).toContain('/api/search?')
    expect(urls[1]).toContain('album_name=Fixture+Album')
    expect(urls[1]).toContain('duration=8')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.track.syncedLyrics).toContain('Found via search')
  })

  it('maps 404 on both get and search to not-found', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 404 })) as unknown as typeof fetch
    const r = await fetchLyrics({ artistName: 'x', trackName: 'y' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.status).toBe('not-found')
  })

  it('maps HTTP 429 to a human-friendly rate-limit message', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 429 })) as unknown as typeof fetch
    const r = await fetchLyrics({ artistName: 'x', trackName: 'y' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.status).toBe('http')
      expect(r.detail).toBe(LRCLIB_RATE_LIMIT_MESSAGE)
      expect(r.detail).not.toMatch(/429/)
    }
  })

  it('maps non-404 non-2xx to http error', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 503 })) as unknown as typeof fetch
    const r = await fetchLyrics({ artistName: 'x', trackName: 'y' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.status).toBe('http')
      expect(r.detail).toMatch(/503/)
    }
  })

  it('honours setLrclibBase so e2e mocks can stand in for lrclib.net', async () => {
    setLrclibBase('http://127.0.0.1:8791')
    expect(getLrclibBase()).toBe('http://127.0.0.1:8791')
    let captured = ''
    globalThis.fetch = vi.fn(async (url: string) => {
      captured = url
      return new Response(JSON.stringify({ trackName: 't', artistName: 'a' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }) as unknown as typeof fetch
    await fetchLyrics({ artistName: 'a', trackName: 't' })
    expect(captured.startsWith('http://127.0.0.1:8791/api/get?')).toBe(true)
  })

  it('maps fetch throw to a human-friendly network error', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    const r = await fetchLyrics({ artistName: 'x', trackName: 'y' })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.status).toBe('network')
      expect(r.detail).toBe(LRCLIB_NETWORK_MESSAGE)
      expect(r.detail).not.toMatch(/Failed to fetch/)
    }
  })

  it('maps abort/timeout to a human-friendly timeout message', async () => {
    vi.useFakeTimers()
    setLrclibTimeoutMs(50)
    globalThis.fetch = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
      })
    })) as unknown as typeof fetch
    const pending = fetchLyrics({ artistName: 'x', trackName: 'y' })
    await vi.advanceTimersByTimeAsync(50)
    const r = await pending
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.status).toBe('network')
      expect(r.detail).toBe(LRCLIB_TIMEOUT_MESSAGE)
      expect(r.detail).not.toMatch(/aborted/i)
    }
  })
})

describe('pickSearchHit', () => {
  it('prefers a synced match over a plain-only hit', () => {
    const picked = pickSearchHit([
      { trackName: 't', artistName: 'a', duration: 8, syncedLyrics: null, plainLyrics: 'plain' },
      { trackName: 't', artistName: 'a', duration: 8, syncedLyrics: '[00:00.00] synced', plainLyrics: 'plain' },
    ], { artistName: 'a', trackName: 't' })
    expect(picked?.syncedLyrics).toContain('synced')
  })

  it('prefers the closest duration among synced matches', () => {
    const picked = pickSearchHit([
      { trackName: 't', artistName: 'a', duration: 200, syncedLyrics: '[00:00.00] long', plainLyrics: null },
      { trackName: 't', artistName: 'a', duration: 9, syncedLyrics: '[00:00.00] close', plainLyrics: null },
    ], { artistName: 'a', trackName: 't', duration: 8 })
    expect(picked?.syncedLyrics).toContain('close')
  })
})
