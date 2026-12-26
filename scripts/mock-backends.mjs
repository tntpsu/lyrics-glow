#!/usr/bin/env node
// Deterministic LRCLIB + Spotify stand-in for the simulator e2e suite.
// No live network. Position advances from wall clock while a track is playing.

import { createServer } from 'node:http'

const PORT = Number(process.env.MOCK_PORT || 8791)

const SYNCED_LRC = `[00:00.00] Line zero
[00:01.00] Line one
[00:02.00] Line two
[00:03.00] Line three
[00:04.00] Line four
[00:05.00] Line five
[00:06.00] Last line`

const NEXT_LRC = `[00:00.00] Next zero
[00:01.00] Next one
[00:02.00] Next two
[00:03.00] Next three
[00:06.00] Next last`

const SEARCH_LRC = `[00:00.00] Search zero
[00:01.00] Search one
[00:02.00] Search two
[00:06.00] Search last`

const state = {
  playing: false,
  track: '',
  artist: '',
  album: 'Fixture Album',
  positionMs: 0,
  durationMs: 8_000,
  anchoredAt: Date.now(),
  missingResolved: false,
  forceError: false,
  lrclibGets: 0,
  lrclibSearches: 0,
  lrclibByTrack: {},
  lrclibSearchQs: [],
}

function currentPositionMs() {
  if (!state.playing) return state.positionMs
  return state.positionMs + (Date.now() - state.anchoredAt)
}

function json(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  })
  res.end(payload)
}

function empty(res, status) {
  res.writeHead(status, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  })
  res.end()
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function applyControl(body) {
  if (typeof body.playing === 'boolean') {
    if (state.playing && !body.playing) state.positionMs = currentPositionMs()
    state.playing = body.playing
    state.anchoredAt = Date.now()
  }
  if (typeof body.track === 'string') state.track = body.track
  if (typeof body.artist === 'string') state.artist = body.artist
  if (typeof body.album === 'string') state.album = body.album
  if (typeof body.positionMs === 'number') {
    state.positionMs = body.positionMs
    state.anchoredAt = Date.now()
  }
  if (typeof body.durationMs === 'number') state.durationMs = body.durationMs
  if (typeof body.missingResolved === 'boolean') state.missingResolved = body.missingResolved
  if (typeof body.forceError === 'boolean') state.forceError = body.forceError
  if (body.resetCounts) {
    state.lrclibGets = 0
    state.lrclibSearches = 0
    state.lrclibByTrack = {}
    state.lrclibSearchQs = []
  }
}

function bumpTrack(track, artist) {
  const key = `${track.toLowerCase()}|${artist.toLowerCase()}`
  state.lrclibByTrack[key] = (state.lrclibByTrack[key] || 0) + 1
}

function lyricsFor(artist, track) {
  if (state.forceError) return { status: 500, body: { error: 'mock lrclib error' } }
  const name = track.toLowerCase()
  if (name === 'missing song' && !state.missingResolved) {
    return { status: 404, body: { error: 'not found' } }
  }
  if (name === 'search song') {
    return { status: 404, body: { error: 'not found' } }
  }
  if (name === 'error song') {
    return { status: 503, body: { error: 'unavailable' } }
  }
  if (name === 'rate song') {
    return { status: 429, body: { error: 'rate limited' } }
  }
  if (name === 'timeout song') {
    return { hang: true }
  }
  if (name === 'plain song') {
    return {
      status: 200,
      body: {
        id: 2,
        trackName: track,
        artistName: artist,
        duration: 8,
        syncedLyrics: null,
        plainLyrics: 'Plain line one\nPlain line two\nPlain line three',
      },
    }
  }
  const synced = name === 'next song' ? NEXT_LRC : SYNCED_LRC
  return {
    status: 200,
    body: {
      id: 1,
      trackName: track || 'Synced Song',
      artistName: artist || 'Fixture',
      duration: 8,
      syncedLyrics: synced,
      plainLyrics: 'plain fallback',
    },
  }
}

function qSearchHits(q) {
  const query = q.toLowerCase().trim()
  if (!query || query === 'no such song xyz') return []
  if (query === 'autocomplete fixture' || query.includes('autocomplete')) {
    return [
      {
        id: 21,
        trackName: 'Plain Song',
        artistName: 'Fixture',
        albumName: 'Plain Album',
        duration: 8,
        syncedLyrics: null,
        plainLyrics: 'Plain line one\nPlain line two\nPlain line three',
      },
      {
        id: 22,
        trackName: 'Synced Song',
        artistName: 'Fixture',
        albumName: 'Fixture Album',
        duration: 8,
        syncedLyrics: SYNCED_LRC,
        plainLyrics: 'plain fallback',
      },
      {
        id: 23,
        trackName: 'Synced Song',
        artistName: 'Fixture',
        albumName: 'Fixture Album',
        duration: 8,
        syncedLyrics: SYNCED_LRC,
        plainLyrics: 'plain fallback',
      },
      {
        id: 24,
        trackName: 'Instrumental',
        artistName: 'Fixture',
        albumName: 'Fixture Album',
        duration: 8,
        instrumental: true,
        syncedLyrics: null,
        plainLyrics: null,
      },
      {
        id: 25,
        trackName: 'Next Song',
        artistName: 'Fixture',
        albumName: 'Fixture Album',
        duration: 8,
        syncedLyrics: NEXT_LRC,
        plainLyrics: 'next fallback',
      },
    ]
  }
  return []
}

function searchHits(artist, track) {
  const name = track.toLowerCase()
  if (name === 'missing song' && !state.missingResolved) return []
  if (name === 'search song') {
    return [{
      id: 3,
      trackName: track,
      artistName: artist,
      duration: 8,
      syncedLyrics: SEARCH_LRC,
      plainLyrics: 'search fallback',
    }]
  }
  const got = lyricsFor(artist, track)
  if (got.hang || got.status !== 200) return []
  return [got.body]
}

function hangUntilAbort(req, res) {
  req.on('close', () => {
    if (!res.writableEnded) res.destroy()
  })
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`)
  if (req.method === 'OPTIONS') {
    empty(res, 204)
    return
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    json(res, 200, { ok: true })
    return
  }

  if (req.method === 'GET' && url.pathname === '/stats') {
    json(res, 200, {
      lrclibGets: state.lrclibGets,
      lrclibSearches: state.lrclibSearches,
      lrclibByTrack: state.lrclibByTrack,
      lrclibSearchQs: state.lrclibSearchQs,
      playing: state.playing,
      track: state.track,
      artist: state.artist,
      album: state.album,
      positionMs: currentPositionMs(),
    })
    return
  }

  if (req.method === 'POST' && url.pathname === '/control') {
    try {
      const raw = await readBody(req)
      applyControl(raw ? JSON.parse(raw) : {})
      json(res, 200, { ok: true, positionMs: currentPositionMs(), playing: state.playing, track: state.track })
    } catch (err) {
      json(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
    return
  }

  if (req.method === 'POST' && (url.pathname === '/api/token' || url.pathname === '/api/token/')) {
    json(res, 200, {
      access_token: 'e2e-oauth-access',
      refresh_token: 'e2e-oauth-refresh',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: 'user-read-currently-playing user-read-playback-state',
    })
    return
  }

  if (req.method === 'GET' && url.pathname === '/v1/me/player/currently-playing') {
    if (!state.playing && !state.track) {
      empty(res, 204)
      return
    }
    json(res, 200, {
      is_playing: state.playing,
      progress_ms: Math.round(currentPositionMs()),
      item: {
        name: state.track,
        duration_ms: state.durationMs,
        artists: [{ name: state.artist }],
        album: { name: state.album },
      },
    })
    return
  }

  if (req.method === 'GET' && url.pathname === '/api/get') {
    const artist = url.searchParams.get('artist_name') || ''
    const track = url.searchParams.get('track_name') || ''
    state.lrclibGets += 1
    bumpTrack(track, artist)
    const result = lyricsFor(artist, track)
    if (result.hang) {
      hangUntilAbort(req, res)
      return
    }
    json(res, result.status, result.body)
    return
  }

  if (req.method === 'GET' && url.pathname === '/api/search') {
    const q = url.searchParams.get('q') || ''
    const artist = url.searchParams.get('artist_name') || ''
    const track = url.searchParams.get('track_name') || ''
    state.lrclibSearches += 1
    if (q) {
      state.lrclibSearchQs.push(q)
      const query = q.toLowerCase().trim()
      if (query === 'rate query') {
        json(res, 429, { error: 'rate limited' })
        return
      }
      if (query === 'timeout query') {
        hangUntilAbort(req, res)
        return
      }
      json(res, 200, qSearchHits(q))
      return
    }
    bumpTrack(track, artist)
    if (track.toLowerCase() === 'rate song') {
      json(res, 429, { error: 'rate limited' })
      return
    }
    if (track.toLowerCase() === 'timeout song') {
      hangUntilAbort(req, res)
      return
    }
    json(res, 200, searchHits(artist, track))
    return
  }

  json(res, 404, { error: 'no mock route' })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock-backends listening on http://127.0.0.1:${PORT}`)
})
