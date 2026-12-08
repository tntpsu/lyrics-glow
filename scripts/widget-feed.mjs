import { parseLrc, pickLineIndex } from '../src/lrc.ts'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const fmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
const clip = (value, n) => Array.from(value.trim().replace(/\s+/g, ' ')).slice(0, n).join('')

export const unavailable = {
  overview: 'Feed unavailable',
  details: 'Check the private widget host',
  updated: 'Not refreshed',
}

let cachedLyrics
async function currentLine(data, fetchImpl, now) {
  const track = data.track
  const artist = data.artist
  if (!artist || !Number.isFinite(data.positionMs)) return 'Timed lyrics unavailable'
  const query = new URLSearchParams({ track_name: track, artist_name: artist })
  if (Number.isFinite(data.durationMs) && data.durationMs > 0) query.set('duration', String(Math.round(data.durationMs / 1000)))
  const key = query.toString()
  if (cachedLyrics?.key !== key || cachedLyrics.expires <= now) {
    const response = await fetchImpl('https://lrclib.net/api/get?' + key, {
      redirect: 'error',
      headers: { 'User-Agent': 'Lyrics Glow G2 widget (https://github.com/tntpsu/lyrics-glow)' },
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok && response.status !== 404) return 'Lyrics lookup unavailable'
    const lyrics = response.ok ? (await response.json()).syncedLyrics : null
    cachedLyrics = {
      key, expires: now + 15 * 60_000, lines: typeof lyrics === 'string' ? parseLrc(lyrics) : [],
    }
  }
  if (!cachedLyrics.lines.length) return 'Timed lyrics unavailable'
  const line = cachedLyrics.lines[pickLineIndex(cachedLyrics.lines, Math.max(0, data.positionMs))]
  return line?.text ? clip(line.text, 96) : 'Instrumental / before first line'
}

export async function formatNowPlaying(data, fetchImpl, now = Date.now()) {
  if (data?.playing === false && data.status === 'ok' && !data.fetchedAt) {
    return { overview: 'Nothing playing', details: '', updated: 'Sample at ' + fmt.format(now) }
  }
  const fetched = Date.parse(data?.fetchedAt)
  if (!Number.isFinite(fetched) || now - fetched > 90_000 || fetched > now + 60_000) return unavailable
  const updated = 'Sample at ' + fmt.format(fetched)
  if (data.playing === false) return { overview: 'Nothing playing', details: '', updated }
  if (data.playing !== true || typeof data.track !== 'string' || !data.track.trim()) return unavailable
  const artist = typeof data.artist === 'string' ? data.artist : ''
  let details
  try {
    details = await currentLine({ ...data, artist }, fetchImpl, now)
  } catch {
    details = 'Lyrics lookup unavailable'
  }
  return { overview: [clip(data.track, 23), clip(artist, 23)].filter(Boolean).join('\n'), details, updated }
}

export function createWidgetFeed({ upstream = 'http://127.0.0.1:8790/now-playing.json', fetchImpl = fetch } = {}) {
  return createServer(async (req, res) => {
    if (req.method !== 'GET' || req.url !== '/status') {
      res.writeHead(404)
      return res.end()
    }
    let snapshot = unavailable
    try {
      const upstreamResponse = await fetchImpl(upstream, { redirect: 'error', signal: AbortSignal.timeout(5000) })
      if (upstreamResponse.ok) snapshot = await formatNowPlaying(await upstreamResponse.json(), fetchImpl)
    } catch {
      // Return a visible offline state instead of leaving the last good content on the lens.
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(snapshot))
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  createWidgetFeed({ upstream: process.env.WIDGET_UPSTREAM_URL }).listen(8792, '127.0.0.1', () => {
    console.log('Widget feed listening on 127.0.0.1:8792/status')
  })
}
