// LRCLIB client. Public CORS-open API at https://lrclib.net — no key required.
// Returns either time-synced (LRC string) or plain (string) lyrics.
// /api/get is the exact-match lookup; /api/search is the fallback when get 404s.

export interface LrclibTrack {
  /** LRCLIB-internal id of the matched record (informational only). */
  id: number
  /** Track title as LRCLIB has it. */
  trackName: string
  /** Artist name as LRCLIB has it. */
  artistName: string
  /** Album name when LRCLIB reports one. */
  albumName: string | null
  /** Track duration in seconds (LRCLIB's metadata, not always present). */
  duration: number | null
  /** Time-synced LRC string, or null if only plain lyrics exist. */
  syncedLyrics: string | null
  /** Untimed plain text fallback. */
  plainLyrics: string | null
}

export type LrclibResult =
  | { ok: true; track: LrclibTrack }
  | { ok: false; status: 'not-found' | 'network' | 'http'; detail?: string }

export interface LrclibQuery {
  artistName: string
  trackName: string
  /** Optional album hint — improves match accuracy. */
  albumName?: string
  /** Optional duration hint in seconds — disambiguates remixes / live versions. */
  duration?: number
}

export const SEARCH_MIN_CHARS = 2
export const SEARCH_DEBOUNCE_MS = 320
export const SEARCH_RESULT_CAP = 10

export type LrclibSearchResult =
  | { ok: true; hits: LrclibTrack[]; instrumentalOnly: boolean }
  | { ok: false; status: 'network' | 'http' | 'aborted'; detail?: string }

const DEFAULT_BASE = 'https://lrclib.net'
const DEFAULT_TIMEOUT_MS = 8_000

export const LRCLIB_RATE_LIMIT_MESSAGE =
  'LRCLIB is rate-limiting requests. Wait a moment and try again.'
export const LRCLIB_TIMEOUT_MESSAGE =
  'LRCLIB request timed out. Check your connection and try again.'
export const LRCLIB_NETWORK_MESSAGE =
  'Could not reach LRCLIB. Check your connection and try again.'

let base = DEFAULT_BASE
let timeoutMs = DEFAULT_TIMEOUT_MS

/** Override the LRCLIB origin. Used by the simulator e2e mock; production stays on lrclib.net. */
export function setLrclibBase(url: string): void {
  const trimmed = url.trim().replace(/\/$/, '')
  base = trimmed || DEFAULT_BASE
}

export function getLrclibBase(): string {
  return base
}

/** Override the request timeout. Used by the simulator e2e mock so timeout cases finish quickly. */
export function setLrclibTimeoutMs(ms: number): void {
  timeoutMs = Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_TIMEOUT_MS
}

// v0.2.1: fetch-log hook so the phone-side debug panel can show every
// LRCLIB call's URL, status, latency, and any error. Same pattern as
// Glance v0.5.1 + Cue v0.3.4. Decoupled — main.ts wires the buffer.
export interface LyricsFetchLog {
  ts: number
  url: string
  via: 'lrclib'
  status: number | null
  ms: number
  ok: boolean
  error?: string
}
let logSink: ((entry: LyricsFetchLog) => void) | null = null
export function setLyricsLogger(sink: ((entry: LyricsFetchLog) => void) | null): void {
  logSink = sink
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const name = 'name' in err ? String((err as { name: unknown }).name) : ''
  const msg = err instanceof Error ? err.message : String(err)
  return name === 'AbortError' || /abort/i.test(msg) || /timed?\s*out/i.test(msg)
}

function httpDetail(status: number): string {
  if (status === 429) return LRCLIB_RATE_LIMIT_MESSAGE
  return `LRCLIB returned HTTP ${status}. Try again in a moment.`
}

function queryParams(query: LrclibQuery): URLSearchParams {
  const params = new URLSearchParams({
    artist_name: query.artistName.trim(),
    track_name: query.trackName.trim(),
  })
  if (query.albumName?.trim()) params.set('album_name', query.albumName.trim())
  if (query.duration && query.duration > 0) params.set('duration', String(Math.round(query.duration)))
  return params
}

function normalizeTrack(
  json: Partial<LrclibTrack> & { name?: string; albumName?: string | null },
  query: LrclibQuery,
): LrclibTrack {
  return {
    id: json.id ?? 0,
    trackName: json.trackName ?? json.name ?? query.trackName.trim(),
    artistName: json.artistName ?? query.artistName.trim(),
    albumName: typeof json.albumName === 'string' && json.albumName.trim() ? json.albumName.trim() : null,
    duration: typeof json.duration === 'number' ? json.duration : null,
    syncedLyrics: json.syncedLyrics ?? null,
    plainLyrics: json.plainLyrics ?? null,
  }
}

function hasLyrics(track: Pick<LrclibTrack, 'syncedLyrics' | 'plainLyrics'>): boolean {
  return Boolean(track.syncedLyrics?.trim() || track.plainLyrics?.trim())
}

/** True when the typed query is long enough to hit LRCLIB. */
export function canSearchQuery(query: string): boolean {
  return query.trim().length >= SEARCH_MIN_CHARS
}

/** Build the free-text `/api/search?q=` URL used by the phone search box. */
export function buildSearchQueryUrl(query: string): string {
  const params = new URLSearchParams({ q: query.trim() })
  return `${base}/api/search?${params.toString()}`
}

/** Format a track duration as `m:ss`. Unknown durations render as an em dash. */
export function formatTrackDuration(seconds: number | null): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '–:––'
  const total = Math.round(seconds)
  const mm = Math.floor(total / 60)
  const ss = (total % 60).toString().padStart(2, '0')
  return `${mm}:${ss}`
}

function searchDedupeKey(track: LrclibTrack): string {
  const duration = track.duration == null ? '' : String(Math.round(track.duration))
  return `${track.trackName.trim().toLowerCase()}|${track.artistName.trim().toLowerCase()}|${duration}`
}

/**
 * Filter, dedupe, and sort raw `/api/search` hits for the phone result list.
 * Drops records with neither synced nor plain lyrics, prefers a synced copy
 * when the same track+artist+duration appears twice, puts synced rows first,
 * and caps the list at SEARCH_RESULT_CAP.
 */
export function prepareSearchHits(raw: unknown[]): { hits: LrclibTrack[]; instrumentalOnly: boolean } {
  const withLyrics: LrclibTrack[] = []
  let sawRecord = false
  for (const hit of raw) {
    if (!hit || typeof hit !== 'object') continue
    sawRecord = true
    const track = normalizeTrack(hit as Partial<LrclibTrack> & { name?: string }, {
      artistName: '',
      trackName: '',
    })
    if (hasLyrics(track)) withLyrics.push(track)
  }

  const byKey = new Map<string, LrclibTrack>()
  for (const track of withLyrics) {
    const key = searchDedupeKey(track)
    const prev = byKey.get(key)
    if (!prev) {
      byKey.set(key, track)
      continue
    }
    if (!prev.syncedLyrics && track.syncedLyrics) byKey.set(key, track)
  }

  const hits = [...byKey.values()]
  hits.sort((a, b) => {
    const aSynced = a.syncedLyrics ? 0 : 1
    const bSynced = b.syncedLyrics ? 0 : 1
    return aSynced - bSynced
  })

  return {
    hits: hits.slice(0, SEARCH_RESULT_CAP),
    instrumentalOnly: sawRecord && withLyrics.length === 0,
  }
}

/** Turn a search-result payload into a loadable track without another HTTP round-trip. */
export function lyricsFromSearchHit(hit: unknown): LrclibResult {
  if (!hit || typeof hit !== 'object') {
    return { ok: false, status: 'not-found', detail: 'Search result is missing lyrics' }
  }
  const track = normalizeTrack(hit as Partial<LrclibTrack> & { name?: string }, {
    artistName: '',
    trackName: '',
  })
  if (!hasLyrics(track)) {
    return { ok: false, status: 'not-found', detail: 'Search result is missing lyrics' }
  }
  return { ok: true, track }
}

export interface SearchController {
  begin: () => { seq: number; signal: AbortSignal }
  isCurrent: (seq: number) => boolean
  abort: () => void
}

/** Sequence IDs + AbortController so a newer keystroke cancels the in-flight search. */
export function createSearchController(): SearchController {
  let seq = 0
  let inflight: AbortController | null = null
  return {
    begin() {
      inflight?.abort()
      inflight = new AbortController()
      seq += 1
      return { seq, signal: inflight.signal }
    },
    isCurrent(n: number) {
      return n === seq
    },
    abort() {
      inflight?.abort()
      inflight = null
      seq += 1
    },
  }
}

/** Prefer a synced match; among those, prefer the closest duration when a hint is present. */
export function pickSearchHit(hits: unknown[], query: LrclibQuery): LrclibTrack | null {
  const tracks: LrclibTrack[] = []
  for (const hit of hits) {
    if (!hit || typeof hit !== 'object') continue
    const track = normalizeTrack(hit as Partial<LrclibTrack> & { name?: string }, query)
    if (hasLyrics(track)) tracks.push(track)
  }
  if (tracks.length === 0) return null
  const synced = tracks.filter(t => t.syncedLyrics)
  const pool = synced.length > 0 ? synced : tracks
  if (query.duration && query.duration > 0) {
    const target = query.duration
    pool.sort((a, b) => {
      const da = a.duration == null ? Number.POSITIVE_INFINITY : Math.abs(a.duration - target)
      const db = b.duration == null ? Number.POSITIVE_INFINITY : Math.abs(b.duration - target)
      return da - db
    })
  }
  return pool[0] ?? null
}

async function requestJson(url: string, callerSignal?: AbortSignal): Promise<
  | { ok: true; status: number; json: unknown; startedAt: number }
  | { ok: false; result: LrclibResult; startedAt: number; aborted?: boolean }
> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const onCallerAbort = () => ctrl.abort()
  if (callerSignal) {
    if (callerSignal.aborted) ctrl.abort()
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true })
  }
  const startedAt = Date.now()
  try {
    const resp = await fetch(url, {
      signal: ctrl.signal,
      headers: { Accept: 'application/json' },
    })
    if (resp.status === 404) {
      logSink?.({ ts: startedAt, url, via: 'lrclib', status: 404, ms: Date.now() - startedAt, ok: false, error: 'not found' })
      return { ok: false, result: { ok: false, status: 'not-found' }, startedAt }
    }
    if (!resp.ok) {
      const detail = httpDetail(resp.status)
      logSink?.({ ts: startedAt, url, via: 'lrclib', status: resp.status, ms: Date.now() - startedAt, ok: false, error: detail })
      return { ok: false, result: { ok: false, status: 'http', detail }, startedAt }
    }
    const json = await resp.json()
    return { ok: true, status: resp.status, json, startedAt }
  } catch (err) {
    if (callerSignal?.aborted) {
      logSink?.({ ts: startedAt, url, via: 'lrclib', status: null, ms: Date.now() - startedAt, ok: false, error: 'cancelled' })
      return { ok: false, result: { ok: false, status: 'network', detail: 'cancelled' }, startedAt, aborted: true }
    }
    const detail = isAbortError(err) ? LRCLIB_TIMEOUT_MESSAGE : LRCLIB_NETWORK_MESSAGE
    logSink?.({ ts: startedAt, url, via: 'lrclib', status: null, ms: Date.now() - startedAt, ok: false, error: detail })
    return { ok: false, result: { ok: false, status: 'network', detail }, startedAt }
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }
}

/**
 * Look up lyrics for a single (artist, track) pair.
 * Tries GET /api/get first; on 404, falls back to GET /api/search and prefers
 * a synced match (and the closest duration when a hint is available).
 */
export async function fetchLyrics(query: LrclibQuery): Promise<LrclibResult> {
  if (!query.artistName.trim() || !query.trackName.trim()) {
    return { ok: false, status: 'not-found', detail: 'Need both artist and track name' }
  }
  const params = queryParams(query)
  const getUrl = `${base}/api/get?${params.toString()}`
  const got = await requestJson(getUrl)
  if (got.ok) {
    const track = normalizeTrack(got.json as Partial<LrclibTrack> & { name?: string }, query)
    logSink?.({ ts: got.startedAt, url: getUrl, via: 'lrclib', status: got.status, ms: Date.now() - got.startedAt, ok: true })
    return { ok: true, track }
  }
  if (got.result.ok === false && got.result.status !== 'not-found') {
    return got.result
  }

  const searchUrl = `${base}/api/search?${params.toString()}`
  const searched = await requestJson(searchUrl)
  if (!searched.ok) {
    if (searched.result.ok === false && searched.result.status === 'not-found') {
      return { ok: false, status: 'not-found' }
    }
    return searched.result
  }
  const hits = Array.isArray(searched.json) ? searched.json : []
  const picked = pickSearchHit(hits, query)
  if (!picked) {
    logSink?.({ ts: searched.startedAt, url: searchUrl, via: 'lrclib', status: searched.status, ms: Date.now() - searched.startedAt, ok: false, error: 'not found' })
    return { ok: false, status: 'not-found' }
  }
  logSink?.({ ts: searched.startedAt, url: searchUrl, via: 'lrclib', status: searched.status, ms: Date.now() - searched.startedAt, ok: true })
  return { ok: true, track: picked }
}

/**
 * Free-text song search for the phone autocomplete box.
 * Hits GET /api/search?q=… and returns filtered, synced-first rows.
 */
export async function searchSongs(query: string, signal?: AbortSignal): Promise<LrclibSearchResult> {
  const q = query.trim()
  if (!canSearchQuery(q)) {
    return { ok: true, hits: [], instrumentalOnly: false }
  }
  const url = buildSearchQueryUrl(q)
  const searched = await requestJson(url, signal)
  if (!searched.ok) {
    if (searched.aborted) return { ok: false, status: 'aborted' }
    if (searched.result.ok === false && searched.result.status === 'not-found') {
      return { ok: true, hits: [], instrumentalOnly: false }
    }
    if (searched.result.ok === false && searched.result.status === 'http') {
      return { ok: false, status: 'http', detail: searched.result.detail }
    }
    return {
      ok: false,
      status: 'network',
      detail: searched.result.ok === false ? searched.result.detail : LRCLIB_NETWORK_MESSAGE,
    }
  }
  const raw = Array.isArray(searched.json) ? searched.json : []
  const prepared = prepareSearchHits(raw)
  logSink?.({
    ts: searched.startedAt,
    url,
    via: 'lrclib',
    status: searched.status,
    ms: Date.now() - searched.startedAt,
    ok: true,
  })
  return { ok: true, hits: prepared.hits, instrumentalOnly: prepared.instrumentalOnly }
}
