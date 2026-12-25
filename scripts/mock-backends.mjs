#!/usr/bin/env node
// Deterministic LRCLIB + phils-bridge stand-in for the simulator e2e suite.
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

const state = {
  playing: false,
  track: '',
  artist: '',
  positionMs: 0,
  durationMs: 8_000,
  anchoredAt: Date.now(),
  missingResolved: false,
  forceError: false,
  lrclibGets: 0,
  lrclibByTrack: {},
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
  if (typeof body.positionMs === 'number') {
    state.positionMs = body.positionMs
    state.anchoredAt = Date.now()
  }
  if (typeof body.durationMs === 'number') state.durationMs = body.durationMs
  if (typeof body.missingResolved === 'boolean') state.missingResolved = body.missingResolved
  if (typeof body.forceError === 'boolean') state.forceError = body.forceError
  if (body.resetCounts) {
    state.lrclibGets = 0
    state.lrclibByTrack = {}
  }
}

function lyricsFor(artist, track) {
  const key = `${artist}`.toLowerCase() + '|' + `${track}`.toLowerCase()
  if (state.forceError) return { status: 500, body: { error: 'mock lrclib error' } }
  if (track.toLowerCase() === 'missing song' && !state.missingResolved) {
    return { status: 404, body: { error: 'not found' } }
  }
  if (track.toLowerCase() === 'error song') {
    return { status: 503, body: { error: 'unavailable' } }
  }
  if (track.toLowerCase() === 'plain song') {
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
  const synced = track.toLowerCase() === 'next song' ? NEXT_LRC : SYNCED_LRC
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
    key,
  }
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
      lrclibByTrack: state.lrclibByTrack,
      playing: state.playing,
      track: state.track,
      artist: state.artist,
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

  if (req.method === 'GET' && url.pathname === '/now-playing.json') {
    json(res, 200, {
      status: 'ok',
      playing: state.playing,
      track: state.track,
      artist: state.artist,
      source: 'Mock',
      positionMs: Math.round(currentPositionMs()),
      durationMs: state.durationMs,
      fetchedAt: new Date().toISOString(),
    })
    return
  }

  if (req.method === 'GET' && url.pathname === '/api/get') {
    const artist = url.searchParams.get('artist_name') || ''
    const track = url.searchParams.get('track_name') || ''
    const key = `${track.toLowerCase()}|${artist.toLowerCase()}`
    state.lrclibGets += 1
    state.lrclibByTrack[key] = (state.lrclibByTrack[key] || 0) + 1
    const result = lyricsFor(artist, track)
    json(res, result.status, result.body)
    return
  }

  json(res, 404, { error: 'no mock route' })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock-backends listening on http://127.0.0.1:${PORT}`)
})
