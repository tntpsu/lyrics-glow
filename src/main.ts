// LyricsGlow — karaoke-through-glasses.
//
// Manual mode: phone-side song picker (artist + title) → LRCLIB lookup →
// 3-line karaoke window on glasses, advanced by a local 250ms tick against
// the LRC timestamps. Manual offset slider compensates for BLE+render lag.
//
// Optional Spotify auto-detect: after the user connects Spotify via PKCE,
// the app polls currently-playing every NOW_PLAYING_POLL_MS, fetches fresh
// LRCLIB lyrics on track change, and anchors playback to the reported position.

import { connectEvenRuntime, type EvenRuntime, type InputSource, type SwipeDir } from './even'
import {
  LYRICS_MENU,
  MENU_CENTER,
  MENU_EARLIER,
  MENU_LATER,
  MENU_RESTART,
  MENU_RESYNC,
  OFFSET_STEP_MS,
  stepOffset,
} from './menu'
import {
  SEARCH_DEBOUNCE_MS,
  canSearchQuery,
  createSearchController,
  fetchLyrics,
  formatTrackDuration,
  lyricsFromSearchHit,
  searchSongs,
  setLrclibBase,
  setLrclibTimeoutMs,
  type LrclibTrack,
} from './lrclib'
import {
  canEnableAutoDetect,
  createPollGuard,
  shouldAttemptLookup,
} from './autodetect'
import {
  glassesControlHint,
  glassesHintToken,
  glassesIdleMode,
  renderGlassesText as renderGlassesLayout,
} from './glasses'
import {
  EMPTY_AUTODETECT_HINT,
  emptyPlaybackHint,
  isEmptyPlaybackHint,
  loadLyricsHint,
  playbackControlState,
  playbackStatusHint,
  searchQueryHint,
  shouldExpandSpotifySetup,
  spotifyConnectHint,
  spotifyDisconnectHint,
} from './phone-ui'
import { copyTextToClipboard } from './spotify-setup'

// Phone-side fetch debug log — captures every LRCLIB call so the user
// can see what the API is returning when something doesn't work. Same
// pattern as Glance v0.5.1 / Cue v0.3.4. Capped, in-memory only.
const FETCH_LOG_CAP = 50
const fetchLog: LyricsFetchLog[] = []
function pushFetchLog(entry: LyricsFetchLog): void {
  fetchLog.unshift(entry)
  if (fetchLog.length > FETCH_LOG_CAP) fetchLog.length = FETCH_LOG_CAP
  renderFetchLog()
}
function fmtAgo(ts: number): string {
  const sec = Math.round((Date.now() - ts) / 1000)
  if (sec < 60) return `${sec}s ago`
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`
  return `${Math.round(sec / 3600)}h ago`
}
function renderFetchLog(): void {
  const el = document.getElementById('fetch-log')
  if (!el) return
  if (fetchLog.length === 0) {
    el.innerHTML = '<div style="color:#7b7b7b;">No fetches yet.</div>'
    return
  }
  el.innerHTML = fetchLog
    .map(e => {
      const status = e.ok
        ? `<span style="color:#2a2;">${e.status ?? '?'}</span>`
        : `<span style="color:#c00;">${e.status ?? 'NET'}</span>`
      const url = e.url.length > 80 ? e.url.slice(0, 77) + '…' : e.url
      const err = e.error ? `<div style="color:#c00; margin-top:.15rem;">↳ ${escapeHtml(e.error)}</div>` : ''
      return `<div style="padding:.35rem 0; border-bottom:1px solid #f0f0f0;">
        <div style="display:flex; gap:.5rem; align-items:center;">
          <span style="color:#999; min-width:6em;">${fmtAgo(e.ts)}</span>
          ${status}
          <span style="color:#555;">${e.via} ${e.ms}ms</span>
        </div>
        <div style="color:#232323; word-break:break-all;">${escapeHtml(url)}</div>
        ${err}
      </div>`
    })
    .join('')
}
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}
setLyricsLogger(pushFetchLog)
import { clampTrackMs, lyricClockMs, parseLrc, pickLineIndex, trackEndMs, type LrcLine } from './lrc'
import { trackKey, type NowPlayingTrack } from './now-playing'
import {
  buildAuthorizeUrl,
  clearAuthCodeFromUrl,
  exchangeCodeForTokens,
  fetchCurrentlyPlayingWithRefresh,
  generateCodeVerifier,
  readAuthCodeFromUrl,
  setSpotifyApiBase,
  setSpotifyTokenBase,
  type SpotifyTokens,
} from './spotify'
import {
  clearLegacyBridgeUrl,
  getAutoDetect,
  getLastSong,
  getOffsetMs,
  getSpotifyClientId,
  getSpotifyTokens,
  getSpotifyVerifier,
  setAutoDetect,
  setLastSong,
  setOffsetMs,
  setSpotifyClientId,
  setSpotifyTokens,
  setSpotifyVerifier,
  setStorageBridge,
} from './storage'
import { setLyricsLogger, type LyricsFetchLog } from './lrclib'

const RENDER_TICK_MS = 250
const NOW_PLAYING_POLL_MS = 3_000 // Spotify poll cadence in auto-detect mode

interface SongState {
  artist: string
  track: string
  /** Parsed timestamped lines, or [] if only plain lyrics were available. */
  lines: LrcLine[]
  /** Untimed plain text, used as fallback display when `lines` is empty. */
  plainLyrics: string | null
  /** Track duration in milliseconds, when LRCLIB or Spotify reported it. */
  durationMs: number | null
}

let even: EvenRuntime | null = null
let song: SongState | null = null

/** Wall-clock timestamp at which the song "started" (track time = 0). */
let startedAtMs = 0
/** Where playback was paused (track time in ms), or 0 when running. */
let pausedAtMs = 0
let isPlaying = false

/** Manual nudge added to "current line" picker — compensates for BLE+render latency. */
let offsetMs = 0
/** Manual line bias — swipe up/down adds ±1 to the picker result. */
let manualLineBias = 0

let renderTimer: ReturnType<typeof setInterval> | null = null
let lastRenderedKey = '' // dedupe identical paints (line index + bias + paused)

let autoDetectOn = false
let nowPlayingTimer: ReturnType<typeof setInterval> | null = null
let lastTrackKey = '' // last track whose lyrics loaded successfully
let failedLookupKey = ''
let failedLookupAtMs = 0
const pollGuard = createPollGuard()
let autoDetectStatus = '' // last status line for the phone-side UI

let spotifyClientId = ''
let spotifyTokens: SpotifyTokens | null = null

const songSearch = createSearchController()
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null
let latestSearchHits: LrclibTrack[] = []

/** Spotify requires the redirect URI to match a registered URI exactly.
 *  We use the page's own origin + path so a page-refresh after auth
 *  lands cleanly back on lyrics-glow itself. The user must paste this
 *  exact value into the Spotify developer dashboard. */
function redirectUri(): string {
  return window.location.origin + window.location.pathname
}

const app = document.querySelector<HTMLDivElement>('#app')!
app.innerHTML = `
  <main style="font-family: system-ui, sans-serif; max-width: 560px; margin: 2rem auto; padding: 0 1rem; color: #232323;">
    <h1 style="margin: 0 0 .25rem 0;">Lyrics Glow <span style="font-size: .55em; color: #7b7b7b; font-weight: 400;">v${__APP_VERSION__}</span></h1>
    <p style="margin: 0 0 1rem 0; color: #555;">Karaoke through your glasses. Search for a song, or type artist and title, then put on the glasses.</p>

    <section style="background: #f5f5f5; padding: 1rem 1.25rem; border-radius: 8px; margin-bottom: 1rem;">
      <label for="song-search" style="display:block; font-size:.85rem; font-weight:600; margin-bottom:.25rem;">Search song</label>
      <div style="position:relative;">
        <input id="song-search" type="text" placeholder="Search song or artist..." autocomplete="off" enterkeyhint="search" style="width:100%; padding:.7rem 2.4rem .7rem .7rem; font-size:1.05rem; box-sizing:border-box; border:1px solid #ccc; border-radius:6px;" />
        <button id="song-search-clear" type="button" aria-label="Clear search" style="display:none; position:absolute; right:.3rem; top:50%; transform:translateY(-50%); border:0; background:transparent; font-size:1.35rem; line-height:1; cursor:pointer; color:#666; padding:.3rem .5rem;">×</button>
      </div>
      <p id="search-status" style="display:none; font-size:.85rem; color:#555; margin:.5rem 0 0 0;"></p>
      <div id="search-results" role="listbox" aria-label="Song search results" style="display:none; margin-top:.55rem;"></div>
      <p style="font-size:.75rem; color:#777; margin:.7rem 0 .85rem 0;">Or enter artist and title exactly.</p>
      <label style="display:block; font-size:.85rem; font-weight:600; margin-bottom:.25rem;">Artist</label>
      <input id="artist" type="text" placeholder="e.g. Queen" style="width:100%; padding:.5rem; font-size:1rem; box-sizing:border-box;" />
      <label style="display:block; font-size:.85rem; font-weight:600; margin:.75rem 0 .25rem;">Title</label>
      <input id="track" type="text" placeholder="e.g. Bohemian Rhapsody" style="width:100%; padding:.5rem; font-size:1rem; box-sizing:border-box;" />

      <div style="display:flex; gap:.5rem; margin-top:1rem;">
        <button id="load" type="button" style="flex:1; padding:.6rem; font-size:1rem; background:#232323; color:#fff; border:0; border-radius:4px; cursor:pointer;">Load lyrics</button>
        <button id="play" type="button" aria-disabled="true" title="Search or load a song first to start playback." style="flex:1; padding:.6rem; font-size:1rem; background:#1a8d3a; color:#fff; border:0; border-radius:4px; cursor:not-allowed; opacity:.45;">▶ Play</button>
        <button id="reset" type="button" aria-disabled="true" title="Search or load a song first to restart playback." style="padding:.6rem .9rem; font-size:1rem; background:#eee; color:#232323; border:0; border-radius:4px; cursor:not-allowed; opacity:.45;">↺</button>
      </div>
      <p id="playback-hint" style="font-size:.85rem; color:#555; margin:.65rem 0 0 0;">Search or load a song first to start playback.</p>

      <label style="display:block; font-size:.85rem; font-weight:600; margin:1rem 0 .25rem;">Offset compensation: <span id="offset-label">0</span> ms</label>
      <input id="offset" type="range" min="-3000" max="3000" step="100" value="0" disabled aria-disabled="true" title="Search or load a song first to adjust sync offset." style="width:100%; opacity:.45;" />
      <p id="offset-hint" style="font-size:.75rem; color:#777; margin:.25rem 0 0 0;">Load a song first to adjust sync offset. Negative = lyrics show earlier. Positive = lyrics show later.</p>
    </section>

    <section style="background:#f5f5f5; padding:1rem 1.25rem; border-radius:8px; margin-bottom:1rem;">
      <h3 style="margin:0 0 .5rem 0; font-size:1rem;">Auto-detect</h3>
      <p style="margin:0 0 .75rem 0; font-size:.85rem; color:#555;">Optional. Connect Spotify to detect the song playing on any device and auto-fetch lyrics on every track change. Manual artist + title lookup works with no setup.</p>

      <details id="spotify-setup" open style="margin:0 0 .85rem 0; background:#fff; border:1px solid #e2e2e2; border-radius:6px; padding:.65rem .8rem;">
        <summary style="cursor:pointer; font-size:.9rem; font-weight:600;">Spotify Client ID setup</summary>
        <ol style="margin:.6rem 0 0 1.1rem; padding:0; font-size:.82rem; color:#444; line-height:1.45;">
          <li style="margin:0 0 .4rem 0;">Go to <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">developer.spotify.com/dashboard</a> and click <strong>Create app</strong> (a free Spotify account works).</li>
          <li style="margin:0 0 .4rem 0;">Add this exact Redirect URI:
            <div style="display:flex; gap:.4rem; align-items:stretch; margin-top:.35rem;">
              <input id="spotify-redirect-uri" type="text" readonly aria-label="Spotify Redirect URI" style="flex:1; display:block; padding:.45rem .5rem; background:#f5f5f5; border:1px solid #ddd; border-radius:4px; font-size:.75rem; word-break:break-all; font-family: ui-monospace, monospace;" />
              <button id="spotify-copy-redirect" type="button" style="padding:.45rem .7rem; cursor:pointer; background:#232323; color:#fff; border:0; border-radius:4px; white-space:nowrap;">Copy</button>
            </div>
          </li>
          <li>Select <strong>Web API</strong> if prompted, save, open <strong>Settings</strong>, and copy the <strong>Client ID</strong> into the field below.</li>
        </ol>
      </details>

      <label style="display:block; font-size:.85rem; font-weight:600; margin-bottom:.25rem;">Spotify Client ID</label>
      <input id="spotify-client-id" type="text" placeholder="paste from developer.spotify.com/dashboard" style="width:100%; padding:.5rem; font-size:.95rem; box-sizing:border-box; font-family: ui-monospace, monospace;" />
      <div style="display:flex; gap:.5rem; margin: .5rem 0;">
        <button id="spotify-connect" type="button" style="padding:.5rem 1rem; cursor:pointer; background:#1DB954; color:#fff; border:0; border-radius:4px;">Connect Spotify</button>
        <button id="spotify-disconnect" type="button" aria-disabled="true" title="Spotify is not connected yet." style="padding:.5rem 1rem; cursor:not-allowed; background:#eee; color:#232323; border:0; border-radius:4px; opacity:.45;">Disconnect</button>
      </div>
      <p id="spotify-status" style="font-size:.75rem; color:#666; margin:0;">—</p>

      <label style="display:flex; align-items:center; gap:.5rem; font-size:.95rem; cursor:pointer; margin-top:1rem;">
        <input id="auto-detect" type="checkbox" /> Use auto-detect
      </label>
      <p id="auto-status" style="font-size:.75rem; color:#666; margin:.5rem 0 0 0;">—</p>
    </section>

    <p id="status" style="font-size:.9rem; color:#444; margin:0 0 .5rem 0;">Initialising…</p>
    <div id="preview-frame" style="width:100%; max-width:576px; container-type:inline-size;">
      <pre id="preview" style="background:#111; color:#7fff7f; margin:0; padding:12px; border-radius:8px; width:100%; min-height:200px; box-sizing:border-box; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:clamp(8px, calc((100cqi - 24px) / 36), 13px); line-height:1.45; white-space:pre; overflow:hidden;">(glasses preview)</pre>
    </div>

    <details style="margin-top:1rem; color:#555;">
      <summary style="cursor:pointer;">Glasses gestures</summary>
      <ul style="font-size:.9rem; line-height:1.6;">
        <li>Single tap — pause / resume</li>
        <li>Swipe up / down — nudge current line ±1</li>
        <li>Ring double-tap — re-anchor to the picker (clear manual line bias)</li>
        <li>Glasses double-tap — exit app</li>
        <li>Tap-and-hold — contextual menu: Restart song, Lyrics earlier / later 500ms, Center on clock, Re-sync to player</li>
      </ul>
    </details>

    <details style="margin-top:1rem;">
      <summary style="cursor:pointer; color:#232323;">Recent fetches (debug)</summary>
      <p style="color:#7b7b7b; font-size:.85em; margin:.5rem 0;">Last 50 calls to LRCLIB with status, latency, error.</p>
      <div style="display:flex; gap:.5rem; margin-bottom:.5rem;">
        <button id="fetch-log-clear" type="button" style="padding:.35rem .7rem; cursor:pointer; background:#eee;">Clear</button>
        <button id="fetch-log-refresh" type="button" style="padding:.35rem .7rem; cursor:pointer; background:#eee;">Refresh</button>
      </div>
      <div id="fetch-log" style="max-width:720px; max-height:280px; overflow-y:auto; font-family: ui-monospace, monospace; font-size:.8em; border:1px solid #ddd; padding:.5rem;"></div>
    </details>

    <p style="font-size:.75rem; color:#999; margin-top:1.5rem;">Lyrics: <a href="https://lrclib.net" target="_blank" rel="noopener">LRCLIB</a> (community-maintained, no account).</p>
  </main>
`

const songSearchInput = app.querySelector<HTMLInputElement>('#song-search')!
const songSearchClearBtn = app.querySelector<HTMLButtonElement>('#song-search-clear')!
const searchStatusEl = app.querySelector<HTMLParagraphElement>('#search-status')!
const searchResultsEl = app.querySelector<HTMLDivElement>('#search-results')!
const artistInput = app.querySelector<HTMLInputElement>('#artist')!
const trackInput = app.querySelector<HTMLInputElement>('#track')!
const loadBtn = app.querySelector<HTMLButtonElement>('#load')!
const playBtn = app.querySelector<HTMLButtonElement>('#play')!
const resetBtn = app.querySelector<HTMLButtonElement>('#reset')!
const offsetSlider = app.querySelector<HTMLInputElement>('#offset')!
const offsetLabel = app.querySelector<HTMLSpanElement>('#offset-label')!
const playbackHintEl = app.querySelector<HTMLParagraphElement>('#playback-hint')!
const offsetHintEl = app.querySelector<HTMLParagraphElement>('#offset-hint')!
const status = app.querySelector<HTMLParagraphElement>('#status')!
const preview = app.querySelector<HTMLPreElement>('#preview')!

function fitPreviewFont(): void {
  // Scale the monospace preview so a full G2 line stays on one row in the phone box.
  let size = 13
  preview.style.fontSize = `${size}px`
  while (preview.scrollWidth > preview.clientWidth + 1 && size > 7) {
    size -= 0.25
    preview.style.fontSize = `${size}px`
  }
}
const autoDetectInput = app.querySelector<HTMLInputElement>('#auto-detect')!
const autoStatus = app.querySelector<HTMLParagraphElement>('#auto-status')!
const spotifyClientIdInput = app.querySelector<HTMLInputElement>('#spotify-client-id')!
const spotifyConnectBtn = app.querySelector<HTMLButtonElement>('#spotify-connect')!
const spotifyDisconnectBtn = app.querySelector<HTMLButtonElement>('#spotify-disconnect')!
const spotifyStatusEl = app.querySelector<HTMLParagraphElement>('#spotify-status')!
const spotifySetupEl = app.querySelector<HTMLDetailsElement>('#spotify-setup')!
const spotifyRedirectEl = app.querySelector<HTMLInputElement>('#spotify-redirect-uri')!
const spotifyCopyBtn = app.querySelector<HTMLButtonElement>('#spotify-copy-redirect')!

spotifyRedirectEl.value = redirectUri()

function setButtonEnabled(button: HTMLButtonElement, enabled: boolean, disabledTitle: string): void {
  button.setAttribute('aria-disabled', enabled ? 'false' : 'true')
  button.title = enabled ? '' : disabledTitle
  button.style.opacity = enabled ? '1' : '0.45'
  button.style.cursor = enabled ? 'pointer' : 'not-allowed'
}

function syncSpotifyButtons(): void {
  const connected = Boolean(spotifyTokens)
  setButtonEnabled(spotifyDisconnectBtn, connected, 'Spotify is not connected yet.')
  spotifySetupEl.open = shouldExpandSpotifySetup(spotifyClientIdInput.value, connected)
}

function idlePlaybackContext(): { autoDetect: boolean; spotifyConnected: boolean } {
  return { autoDetect: autoDetectOn, spotifyConnected: Boolean(spotifyTokens) }
}

function currentEmptyHint(): string {
  return emptyPlaybackHint(idlePlaybackContext())
}

function syncIdlePresentation(): void {
  syncPlaybackControls()
  if (!song && isEmptyPlaybackHint(status.textContent)) {
    status.textContent = currentEmptyHint()
  }
  lastRenderedKey = ''
  logUiSnapshot()
  void paint()
}

function syncPlaybackControls(): void {
  const state = playbackControlState(Boolean(song), idlePlaybackContext())
  setButtonEnabled(playBtn, !state.playDisabled, currentEmptyHint())
  setButtonEnabled(resetBtn, !state.restartDisabled, 'Search or load a song first to restart playback.')
  offsetSlider.disabled = state.offsetDisabled
  offsetSlider.setAttribute('aria-disabled', state.offsetDisabled ? 'true' : 'false')
  offsetSlider.title = state.offsetDisabled ? 'Search or load a song first to adjust sync offset.' : ''
  offsetSlider.style.opacity = state.offsetDisabled ? '0.45' : '1'
  playbackHintEl.style.display = state.hint ? 'block' : 'none'
  playbackHintEl.textContent = state.hint
  offsetHintEl.textContent = state.offsetDisabled
    ? 'Load a song first to adjust sync offset. Negative = lyrics show earlier. Positive = lyrics show later.'
    : 'Negative = lyrics show earlier. Positive = lyrics show later.'
  if (song && isEmptyPlaybackHint(status.textContent)) {
    status.textContent = even
      ? 'Glasses connected.'
      : 'Running outside the Even runtime — browser preview only.'
  }
}

function explainEmptyPlayback(): void {
  const hint = currentEmptyHint()
  status.textContent = hint
  playbackHintEl.style.display = 'block'
  playbackHintEl.textContent = hint
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:ui-action] empty-playback hint=${hint}`)
}

function logUiSnapshot(): void {
  const state = playbackControlState(Boolean(song), idlePlaybackContext())
  const redirect = encodeURIComponent(redirectUri())
  const hintText = encodeURIComponent(state.hint)
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:ui] loaded=${song ? 1 : 0} play=${state.playDisabled ? 'disabled' : 'enabled'} restart=${state.restartDisabled ? 'disabled' : 'enabled'} offset=${state.offsetDisabled ? 'disabled' : 'enabled'} hint=${state.hint ? 1 : 0} hintText=${hintText} statusHint=${isEmptyPlaybackHint(status.textContent) ? 1 : 0} auto=${autoDetectOn ? 1 : 0} idle=${glassesIdleMode(idlePlaybackContext())} spotifyGuide=${spotifySetupEl.open ? 1 : 0} copy=${spotifyCopyBtn ? 1 : 0} redirect=${redirect} connected=${spotifyTokens ? 1 : 0}`)
}

spotifyClientIdInput.addEventListener('change', async () => {
  spotifyClientId = spotifyClientIdInput.value.trim()
  await setSpotifyClientId(spotifyClientId)
  syncSpotifyButtons()
  logUiSnapshot()
})

spotifyCopyBtn.addEventListener('click', async () => {
  const uri = redirectUri()
  spotifyRedirectEl.value = uri
  const ok = await copyTextToClipboard(uri)
  if (!ok) {
    spotifyRedirectEl.focus()
    spotifyRedirectEl.select()
  }
  spotifyCopyBtn.textContent = ok ? 'Copied!' : 'Selected'
  window.setTimeout(() => { spotifyCopyBtn.textContent = 'Copy' }, 1_500)
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:spotify-copy] ok=${ok ? 1 : 0} selected=${ok ? 0 : 1} uri=${encodeURIComponent(uri)}`)
})

spotifyConnectBtn.addEventListener('click', async () => {
  const id = spotifyClientIdInput.value.trim()
  const missing = spotifyConnectHint(id)
  if (missing) {
    spotifyStatusEl.textContent = missing
    spotifyStatusEl.style.color = '#c00'
    spotifySetupEl.open = true
    // eslint-disable-next-line no-console
    console.log(`[lyricsglow:ui-action] spotify-connect-missing`)
    return
  }
  await setSpotifyClientId(id)
  spotifyClientId = id
  // Show the user the redirect URI they need to register in their dev
  // dashboard before sending them off — a misconfigured redirect URI
  // results in a confusing Spotify error page mid-flow.
  const verifier = generateCodeVerifier()
  await setSpotifyVerifier(verifier)
  const url = await buildAuthorizeUrl({ clientId: id, redirectUri: redirectUri() }, verifier)
  spotifyStatusEl.style.color = '#666'
  spotifyStatusEl.textContent = `Make sure ${redirectUri()} is in your Spotify app's redirect URIs, then approve.`
  window.location.href = url
})

spotifyDisconnectBtn.addEventListener('click', async () => {
  const blocked = spotifyDisconnectHint(Boolean(spotifyTokens))
  if (blocked) {
    spotifyStatusEl.textContent = blocked
    spotifyStatusEl.style.color = '#c00'
    // eslint-disable-next-line no-console
    console.log(`[lyricsglow:ui-action] spotify-disconnect-idle`)
    return
  }
  spotifyTokens = null
  await setSpotifyTokens(null)
  await setSpotifyVerifier('')
  spotifyStatusEl.textContent = 'Disconnected.'
  spotifyStatusEl.style.color = '#666'
  if (autoDetectOn) {
    autoDetectOn = false
    autoDetectInput.checked = false
    void setAutoDetect(false)
    stopAutoDetect()
  }
  syncSpotifyButtons()
  syncIdlePresentation()
})

// --- timing ---

function songEndMs(): number {
  if (!song) return 0
  const lastLyric = song.lines[song.lines.length - 1]?.timeMs ?? 0
  return trackEndMs(song.durationMs, lastLyric)
}

function nowTrackMs(): number {
  const raw = isPlaying ? Date.now() - startedAtMs : pausedAtMs
  return clampTrackMs(raw, songEndMs())
}

function setPlaying(next: boolean): void {
  if (next === isPlaying) return
  if (next) {
    // Resuming — pin start so nowTrackMs picks up where we left off.
    startedAtMs = Date.now() - pausedAtMs
    isPlaying = true
    playBtn.textContent = '❙❙ Pause'
    if (!renderTimer) renderTimer = setInterval(() => void paint(), RENDER_TICK_MS)
  } else {
    pausedAtMs = nowTrackMs()
    isPlaying = false
    playBtn.textContent = '▶ Play'
  }
  void paint()
}

function resetPlayback(): void {
  pausedAtMs = 0
  startedAtMs = Date.now()
  manualLineBias = 0
  void paint()
}

function durationMsFromTrack(durationSec: number | null, fallbackMs?: number | null): number | null {
  if (typeof durationSec === 'number' && durationSec > 0) return Math.round(durationSec * 1000)
  if (typeof fallbackMs === 'number' && fallbackMs > 0) return fallbackMs
  return null
}

// --- glasses render ---

function renderGlassesText(): string {
  return renderGlassesLayout({
    song: song
      ? {
        artist: song.artist,
        track: song.track,
        lines: song.lines,
        plainLyrics: song.plainLyrics,
      }
      : null,
    playing: isPlaying,
    trackMs: nowTrackMs(),
    offsetMs,
    lineBias: manualLineBias,
    durationMs: song ? songEndMs() : null,
    autoDetect: autoDetectOn,
    spotifyConnected: Boolean(spotifyTokens),
  })
}

async function paint(): Promise<void> {
  const t = lyricClockMs(nowTrackMs(), offsetMs)
  const idxBase = song ? pickLineIndex(song.lines, t) : -2
  const plain = song && song.lines.length === 0 ? 1 : 0
  const trackSlug = song ? encodeURIComponent(song.track) : ''
  // State log fires every tick so the regression harness can latch on at any
  // moment. The render-side dedupe (`lastRenderedKey`) prevents redundant BLE
  // writes when the visible content hasn't changed.
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:state] line=${idxBase} bias=${manualLineBias} playing=${isPlaying ? 1 : 0} loaded=${song ? 1 : 0} offset=${offsetMs} t=${Math.round(t)} plain=${plain} track=${trackSlug} hint=${glassesHintToken(Boolean(song), isPlaying)}`)
  const text = renderGlassesText()
  const key = `${text}`
  if (key === lastRenderedKey) return
  lastRenderedKey = key
  preview.textContent = text
  fitPreviewFont()
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:glasses] hint=${glassesControlHint(Boolean(song), isPlaying, idlePlaybackContext())}`)
  if (even) await even.render(text)
}

// --- input handlers ---

function onTap(_source: InputSource): void {
  if (!song) {
    explainEmptyPlayback()
    return
  }
  setPlaying(!isPlaying)
}

function onSwipe(dir: SwipeDir, _source: InputSource): void {
  if (!song || song.lines.length === 0) return
  manualLineBias += dir === 'down' ? +1 : -1
  void paint()
}

function onDoubleTap(source: InputSource): void {
  if (source === 'ring') {
    manualLineBias = 0
    void paint()
    return
  }
  if (even) void even.exitApp()
}

// --- contextual menu (tap-and-hold) ---

// The offset is the same value the phone slider edits, so the slider is
// kept in step and the change persists like a slider move.
function nudgeOffset(deltaMs: number): void {
  offsetMs = stepOffset(offsetMs, deltaMs)
  offsetSlider.value = String(offsetMs)
  offsetLabel.textContent = String(offsetMs)
  void setOffsetMs(offsetMs)
  void paint()
}

function onMenuSelect(id: number): void {
  if (id === MENU_RESTART) {
    if (song) resetPlayback()
  } else if (id === MENU_EARLIER) {
    nudgeOffset(-OFFSET_STEP_MS)
  } else if (id === MENU_LATER) {
    nudgeOffset(OFFSET_STEP_MS)
  } else if (id === MENU_CENTER) {
    manualLineBias = 0
    void paint()
  } else if (id === MENU_RESYNC) {
    // Forget the current track key so the next poll reloads lyrics and
    // re-anchors to the player's reported position.
    if (!autoDetectOn) {
      autoStatus.textContent = 'Re-sync needs auto-detect on.'
      return
    }
    lastTrackKey = ''
    void pollNowPlaying()
  }
}

function lookupFailureMessage(status: 'not-found' | 'network' | 'http', detail: string | undefined, track: string, artist: string): string {
  if (status === 'not-found') {
    return `LRCLIB has no entry for “${track}” by ${artist}. Try a different spelling.`
  }
  return detail || 'LRCLIB lookup failed. Try again in a moment.'
}

// --- load lyrics ---

function setSearchStatus(message: string, tone: 'muted' | 'error' = 'muted'): void {
  if (!message) {
    searchStatusEl.style.display = 'none'
    searchStatusEl.textContent = ''
    return
  }
  searchStatusEl.style.display = 'block'
  searchStatusEl.style.color = tone === 'error' ? '#c00' : '#555'
  searchStatusEl.textContent = message
}

function collapseSearchResults(): void {
  latestSearchHits = []
  searchResultsEl.innerHTML = ''
  searchResultsEl.style.display = 'none'
}

function syncSearchClearButton(): void {
  songSearchClearBtn.style.display = songSearchInput.value ? 'inline-block' : 'none'
}

function logSearchSnapshot(payload: string): void {
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:search] ${payload}`)
}

function renderSearchHits(hits: LrclibTrack[]): void {
  latestSearchHits = hits
  if (hits.length === 0) {
    searchResultsEl.innerHTML = ''
    searchResultsEl.style.display = 'none'
    return
  }
  searchResultsEl.style.display = 'block'
  searchResultsEl.innerHTML = hits.map((hit, index) => {
    const synced = Boolean(hit.syncedLyrics)
    const badge = synced ? 'Synced' : 'Plain'
    const badgeColor = synced ? '#1a8d3a' : '#8a6d1b'
    const album = hit.albumName ? ` · ${escapeHtml(hit.albumName)}` : ''
    const duration = formatTrackDuration(hit.duration)
    return `<button type="button" class="search-hit" data-index="${index}" data-synced="${synced ? 1 : 0}" data-duration="${escapeHtml(duration)}" data-badge="${badge}" role="option" style="display:block; width:100%; text-align:left; padding:.75rem .8rem; margin:0 0 .4rem 0; border:1px solid #ddd; border-radius:6px; background:#fff; cursor:pointer;">
      <div style="display:flex; justify-content:space-between; gap:.6rem; align-items:flex-start;">
        <div>
          <div style="font-weight:600; font-size:1rem;">${escapeHtml(hit.trackName || '(untitled)')}</div>
          <div style="font-size:.85rem; color:#555; margin-top:.15rem;">${escapeHtml(hit.artistName || '(unknown artist)')}${album}</div>
        </div>
        <div style="text-align:right; white-space:nowrap;">
          <div style="font-size:.8rem; color:#555;">${escapeHtml(duration)}</div>
          <div style="display:inline-block; margin-top:.25rem; padding:.1rem .4rem; border-radius:999px; font-size:.7rem; font-weight:700; color:#fff; background:${badgeColor};">${badge}</div>
        </div>
      </div>
    </button>`
  }).join('')
}

async function applyLoadedTrack(track: LrclibTrack, source: 'manual' | 'search'): Promise<void> {
  await setLastSong(track.artistName, track.trackName)
  const lrcLines = track.syncedLyrics ? parseLrc(track.syncedLyrics) : []
  song = {
    artist: track.artistName,
    track: track.trackName,
    lines: lrcLines,
    plainLyrics: track.plainLyrics,
    durationMs: durationMsFromTrack(track.duration),
  }
  pausedAtMs = 0
  startedAtMs = Date.now()
  manualLineBias = 0
  isPlaying = false
  playBtn.textContent = '▶ Play'
  if (lrcLines.length === 0) {
    status.textContent = `Loaded plain lyrics only — ${song.plainLyrics?.split('\n').length ?? 0} lines (no time-sync).`
  } else {
    status.textContent = `Loaded ${lrcLines.length} time-synced lines. Tap glasses (or Play) to start.`
  }
  syncPlaybackControls()
  logUiSnapshot()
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:load] status=ok lines=${lrcLines.length} plain=${lrcLines.length === 0 ? 1 : 0} source=${source}`)
  await paint()
}

async function loadFromInputs(): Promise<void> {
  const artist = artistInput.value.trim()
  const track = trackInput.value.trim()
  const missing = loadLyricsHint(artist, track)
  if (missing) {
    status.textContent = missing
    return
  }
  status.textContent = `Looking up “${track}” by ${artist}…`
  loadBtn.disabled = true
  const result = await fetchLyrics({ artistName: artist, trackName: track })
  loadBtn.disabled = false
  if (result.ok === false) {
    const r = result
    status.textContent = lookupFailureMessage(r.status, r.detail, track, artist)
    // eslint-disable-next-line no-console
    console.log(`[lyricsglow:load] status=${r.status} detail=${r.detail ?? ''}`)
    return
  }
  await applyLoadedTrack(result.track, 'manual')
}

async function loadFromSearchHit(hit: LrclibTrack): Promise<void> {
  const result = lyricsFromSearchHit(hit)
  if (result.ok === false) {
    status.textContent = result.detail || 'That search result has no lyrics.'
    return
  }
  artistInput.value = result.track.artistName
  trackInput.value = result.track.trackName
  collapseSearchResults()
  setSearchStatus('')
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:search-pick] artist=${encodeURIComponent(result.track.artistName)} title=${encodeURIComponent(result.track.trackName)} collapsed=1`)
  await applyLoadedTrack(result.track, 'search')
}

async function runSongSearch(): Promise<void> {
  const q = songSearchInput.value.trim()
  if (!canSearchQuery(q)) {
    songSearch.abort()
    collapseSearchResults()
    setSearchStatus('')
    return
  }
  const { seq, signal } = songSearch.begin()
  collapseSearchResults()
  setSearchStatus('Searching…')
  logSearchSnapshot(`status=searching q=${encodeURIComponent(q)}`)
  const result = await searchSongs(q, signal)
  if (!songSearch.isCurrent(seq)) return
  if (result.ok === false) {
    if (result.status === 'aborted') return
    collapseSearchResults()
    const detail = result.detail || 'LRCLIB search failed. Try again in a moment.'
    setSearchStatus(detail, 'error')
    logSearchSnapshot(`status=${result.status} q=${encodeURIComponent(q)} detail=${detail}`)
    return
  }
  if (result.hits.length === 0) {
    collapseSearchResults()
    const message = result.instrumentalOnly
      ? `No lyrics found for "${q}"`
      : `No songs found for "${q}"`
    setSearchStatus(message)
    logSearchSnapshot(`status=empty q=${encodeURIComponent(q)} instrumental=${result.instrumentalOnly ? 1 : 0} detail=${message}`)
    return
  }
  setSearchStatus('')
  renderSearchHits(result.hits)
  const order = result.hits.map(h => (h.syncedLyrics ? 'synced' : 'plain')).join(',')
  const badges = result.hits.map(h => (h.syncedLyrics ? 'Synced' : 'Plain')).join(',')
  const durations = result.hits.map(h => formatTrackDuration(h.duration)).join(',')
  const tracks = result.hits.map(h => h.trackName).join('|')
  logSearchSnapshot(`status=ok q=${encodeURIComponent(q)} count=${result.hits.length} order=${order} badges=${badges} durations=${durations} tracks=${tracks}`)
}

function scheduleSongSearch(): void {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer)
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null
    void runSongSearch()
  }, SEARCH_DEBOUNCE_MS)
}

function clearSongSearch(): void {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer)
    searchDebounceTimer = null
  }
  songSearch.abort()
  songSearchInput.value = ''
  syncSearchClearButton()
  collapseSearchResults()
  setSearchStatus('')
}

loadBtn.addEventListener('click', () => { void loadFromInputs() })
playBtn.addEventListener('click', () => {
  if (!song) {
    explainEmptyPlayback()
    return
  }
  setPlaying(!isPlaying)
})
resetBtn.addEventListener('click', () => {
  if (!song) {
    explainEmptyPlayback()
    status.textContent = 'Search or load a song first to restart playback.'
    return
  }
  resetPlayback()
})

songSearchInput.addEventListener('input', () => {
  syncSearchClearButton()
  if (!canSearchQuery(songSearchInput.value)) {
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer)
      searchDebounceTimer = null
    }
    songSearch.abort()
    collapseSearchResults()
    setSearchStatus('')
    return
  }
  scheduleSongSearch()
})
songSearchInput.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return
  event.preventDefault()
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer)
    searchDebounceTimer = null
  }
  const short = searchQueryHint(songSearchInput.value)
  if (short) {
    setSearchStatus(short)
    return
  }
  if (!songSearchInput.value.trim()) {
    setSearchStatus('Type a song or artist to search.')
    return
  }
  void runSongSearch()
})
songSearchClearBtn.addEventListener('click', () => {
  clearSongSearch()
  songSearchInput.focus()
})
searchResultsEl.addEventListener('click', event => {
  const target = event.target as HTMLElement | null
  const button = target?.closest<HTMLButtonElement>('button.search-hit')
  if (!button) return
  const index = Number(button.dataset.index)
  const hit = latestSearchHits[index]
  if (hit) void loadFromSearchHit(hit)
})

// Wire fetch-log debug panel buttons (DOM elements added in v0.2.1)
const fetchLogClearBtn = document.getElementById('fetch-log-clear') as HTMLButtonElement | null
const fetchLogRefreshBtn = document.getElementById('fetch-log-refresh') as HTMLButtonElement | null
if (fetchLogClearBtn) fetchLogClearBtn.addEventListener('click', () => { fetchLog.length = 0; renderFetchLog() })
if (fetchLogRefreshBtn) fetchLogRefreshBtn.addEventListener('click', () => renderFetchLog())
renderFetchLog()
offsetSlider.addEventListener('input', () => {
  if (!song) {
    offsetSlider.value = String(offsetMs)
    explainEmptyPlayback()
    status.textContent = 'Search or load a song first to adjust sync offset.'
    return
  }
  offsetMs = parseInt(offsetSlider.value, 10) || 0
  offsetLabel.textContent = String(offsetMs)
  void setOffsetMs(offsetMs)
  void paint()
})

// --- auto-detect ---

function clearLoadedSong(reason: string): void {
  song = null
  isPlaying = false
  pausedAtMs = 0
  startedAtMs = Date.now()
  manualLineBias = 0
  playBtn.textContent = '▶ Play'
  syncPlaybackControls()
  status.textContent = reason
  lastRenderedKey = ''
  logUiSnapshot()
  void paint()
}

async function loadFromTrack(
  artist: string,
  track: string,
  anchorPositionMs: number,
  extras?: { album?: string; durationMs?: number | null },
): Promise<boolean> {
  // Mirror loadFromInputs but with a known starting position so the karaoke
  // clock anchors to where playback actually is, not where it began.
  const durationSec = extras?.durationMs && extras.durationMs > 0 ? extras.durationMs / 1000 : undefined
  const result = await fetchLyrics({
    artistName: artist,
    trackName: track,
    albumName: extras?.album,
    duration: durationSec,
  })
  if (result.ok === false) {
    const r = result
    autoDetectStatus =
      r.status === 'not-found'
        ? `No LRCLIB match for ${track} — ${artist}`
        : (r.detail || `Lookup failed: ${r.status}`)
    autoStatus.textContent = autoDetectStatus
    // Drop the previous track's lyrics so they don't keep scrolling as if
    // they belonged to the new song.
    clearLoadedSong(autoDetectStatus)
    // eslint-disable-next-line no-console
    console.log(`[lyricsglow:load] status=${r.status} auto=1 detail=${r.detail ?? ''}`)
    return false
  }
  await setLastSong(artist, track)
  const lrcLines = result.track.syncedLyrics ? parseLrc(result.track.syncedLyrics) : []
  song = {
    artist: result.track.artistName,
    track: result.track.trackName,
    lines: lrcLines,
    plainLyrics: result.track.plainLyrics,
    durationMs: durationMsFromTrack(result.track.duration, extras?.durationMs),
  }
  const clampedAnchor = clampTrackMs(anchorPositionMs, songEndMs())
  pausedAtMs = clampedAnchor
  startedAtMs = Date.now() - clampedAnchor
  manualLineBias = 0
  isPlaying = true
  playBtn.textContent = '❙❙ Pause'
  artistInput.value = artist
  trackInput.value = track
  if (!renderTimer) renderTimer = setInterval(() => void paint(), RENDER_TICK_MS)
  autoDetectStatus = `Auto-loaded: ${result.track.trackName} — ${result.track.artistName}${
    lrcLines.length > 0 ? '' : ' (plain only)'
  }`
  autoStatus.textContent = autoDetectStatus
  status.textContent = autoDetectStatus
  syncPlaybackControls()
  logUiSnapshot()
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:load] status=ok lines=${lrcLines.length} plain=${lrcLines.length === 0 ? 1 : 0} auto=1`)
  await paint()
  return true
}

async function pollNowPlaying(): Promise<void> {
  if (!autoDetectOn) return
  const seq = pollGuard.tryBegin()
  if (seq === null) return
  try {
    if (!spotifyTokens || !spotifyClientId) {
      autoDetectStatus = 'Idle — connect Spotify to use auto-detect'
      autoStatus.textContent = autoDetectStatus
      return
    }

    const sp = await fetchCurrentlyPlayingWithRefresh(
      spotifyTokens,
      spotifyClientId,
      async next => { spotifyTokens = next; await setSpotifyTokens(next) },
    )
    if (!pollGuard.isCurrent(seq) || !autoDetectOn) return

    let t: NowPlayingTrack | null = null
    if (sp.ok) {
      t = sp.track
    } else if (sp.status === 'unauthorized') {
      autoDetectStatus = 'Spotify auth expired — reconnect'
      autoStatus.textContent = autoDetectStatus
      return
    } else if (sp.status === 'nothing-playing') {
      t = { playing: false }
    } else {
      autoDetectStatus = `Spotify: ${sp.status}${sp.detail ? ` (${sp.detail})` : ''}`
      autoStatus.textContent = autoDetectStatus
      return
    }

    if (!pollGuard.isCurrent(seq) || !autoDetectOn) return

    if (!t.playing) {
      if (isPlaying) {
        // Player stopped → pause our karaoke clock so it stops moving.
        setPlaying(false)
      }
      autoDetectStatus = 'Idle — nothing playing'
      autoStatus.textContent = autoDetectStatus
      lastTrackKey = ''
      return
    }
    const key = trackKey(t)
    if (shouldAttemptLookup(key, lastTrackKey, failedLookupKey, failedLookupAtMs, Date.now())) {
      // Track change — fetch fresh lyrics and anchor to the reported
      // position. Only record lastTrackKey after a successful load so a
      // failed lookup can retry after LOOKUP_RETRY_MS.
      const loaded = await loadFromTrack(t.artist ?? '', t.track ?? '', t.positionMs ?? 0, {
        album: t.album,
        durationMs: t.durationMs,
      })
      if (!pollGuard.isCurrent(seq) || !autoDetectOn) return
      if (loaded) {
        lastTrackKey = key
        failedLookupKey = ''
        failedLookupAtMs = 0
      } else {
        lastTrackKey = ''
        failedLookupKey = key
        failedLookupAtMs = Date.now()
      }
      return
    }
    if (key && key === failedLookupKey && !song) {
      // Still cooling down after a failed lookup — keep the error visible
      // and do not resume the previous track's lyrics.
      autoStatus.textContent = autoDetectStatus
      return
    }
    // Same track — drift correction. If our clock has drifted more than 2s
    // from the reported position, re-anchor.
    if (t.positionMs !== null && t.positionMs !== undefined && song) {
      const ourPos = isPlaying ? Date.now() - startedAtMs : pausedAtMs
      const reported = clampTrackMs(t.positionMs, songEndMs())
      if (Math.abs(ourPos - reported) > 2_000) {
        pausedAtMs = reported
        startedAtMs = Date.now() - reported
        if (!isPlaying) {
          isPlaying = true
          playBtn.textContent = '❙❙ Pause'
        }
        autoDetectStatus = `Re-anchored to ${Math.round(reported / 1000)}s`
        autoStatus.textContent = autoDetectStatus
        // eslint-disable-next-line no-console
        console.log(`[lyricsglow:autodetect] reanchor pos=${Math.round(reported)}`)
      }
    }
  } finally {
    pollGuard.end(seq)
  }
}

function startAutoDetect(): void {
  if (nowPlayingTimer) return
  nowPlayingTimer = setInterval(() => void pollNowPlaying(), NOW_PLAYING_POLL_MS)
  void pollNowPlaying() // fire one immediately
}

function stopAutoDetect(): void {
  if (nowPlayingTimer) {
    clearInterval(nowPlayingTimer)
    nowPlayingTimer = null
  }
  pollGuard.invalidate()
  lastTrackKey = ''
  failedLookupKey = ''
  failedLookupAtMs = 0
  autoDetectStatus = 'Auto-detect off'
  autoStatus.textContent = autoDetectStatus
}

autoDetectInput.addEventListener('change', () => {
  const wantOn = autoDetectInput.checked
  if (wantOn && !canEnableAutoDetect(Boolean(spotifyTokens))) {
    autoDetectInput.checked = false
    autoDetectOn = false
    void setAutoDetect(false)
    autoDetectStatus = EMPTY_AUTODETECT_HINT
    autoStatus.textContent = autoDetectStatus
    syncIdlePresentation()
    return
  }
  autoDetectOn = wantOn
  void setAutoDetect(autoDetectOn)
  if (autoDetectOn) {
    startAutoDetect()
  } else {
    stopAutoDetect()
  }
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:ui-action] autodetect ${autoDetectOn ? 'on' : 'off'} connected=${spotifyTokens ? 1 : 0}`)
  syncIdlePresentation()
})

// --- bootstrap ---

async function bootstrap(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log('[lyricsglow] bootstrap start')
  status.textContent = 'Connecting to glasses…'
  even = await connectEvenRuntime(`Lyrics Glow v${__APP_VERSION__}\n\nLoading…`, LYRICS_MENU)

  if (even) {
    setStorageBridge({ getStorage: even.getStorage, setStorage: even.setStorage })
  }

  // Simulator / local e2e: query params can point LRCLIB + Spotify at a
  // mock server and optionally auto-load or enable auto-detect. Gated to
  // Vite DEV so a packaged build ignores them. Network overrides and the
  // OAuth persist hook run before the callback exchange so a mocked
  // `?code=` reload can finish PKCE against the mock token endpoint.
  const e2e = import.meta.env.DEV ? new URLSearchParams(window.location.search) : null
  if (e2e?.get('e2e') === '1') {
    const lrclib = e2e.get('lrclib')
    if (lrclib) setLrclibBase(lrclib)
    const timeout = Number(e2e.get('timeoutMs') || '')
    if (Number.isFinite(timeout) && timeout > 0) setLrclibTimeoutMs(timeout)
    const spotifyApi = e2e.get('spotify')
    if (spotifyApi) setSpotifyApiBase(spotifyApi)
    const spotifyTokenUrl = e2e.get('spotifyTokenUrl')
    if (spotifyTokenUrl) setSpotifyTokenBase(spotifyTokenUrl)
    if (e2e.get('persistSpotify') === '1') {
      const persistId = e2e.get('spotifyClientId')
      const persistVerifier = e2e.get('spotifyVerifier')
      if (persistId) await setSpotifyClientId(persistId)
      if (persistVerifier) await setSpotifyVerifier(persistVerifier)
    }
  }

  // Hydrate stored config. Old installs may still have a local-bridge URL;
  // ignore it and clear the leftover key so it cannot affect this build.
  const last = await getLastSong()
  artistInput.value = last.artist
  trackInput.value = last.track
  offsetMs = await getOffsetMs()
  offsetSlider.value = String(offsetMs)
  offsetLabel.textContent = String(offsetMs)
  await clearLegacyBridgeUrl()

  // Spotify hydrate.
  spotifyClientId = await getSpotifyClientId()
  spotifyClientIdInput.value = spotifyClientId
  const storedTokens = await getSpotifyTokens()
  if (storedTokens) {
    spotifyTokens = { ...storedTokens }
  }

  // OAuth callback: if Spotify just redirected here with ?code=...,
  // exchange the code for tokens. The verifier was stashed in storage
  // before redirecting.
  const authCode = readAuthCodeFromUrl()
  if (authCode) {
    const verifier = await getSpotifyVerifier()
    if (verifier && spotifyClientId) {
      try {
        const next = await exchangeCodeForTokens(authCode, verifier, spotifyClientId, redirectUri())
        spotifyTokens = next
        await setSpotifyTokens(next)
        await setSpotifyVerifier('')
        spotifyStatusEl.textContent = 'Connected ✓'
        spotifyStatusEl.style.color = '#1a8d3a'
        syncSpotifyButtons()
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        spotifyStatusEl.textContent = `Connect failed: ${msg.slice(0, 100)}`
        spotifyStatusEl.style.color = '#c00'
      }
    }
    clearAuthCodeFromUrl()
  }
  if (spotifyTokens) {
    spotifyStatusEl.textContent = 'Connected ✓'
    spotifyStatusEl.style.color = '#1a8d3a'
  } else if (!spotifyStatusEl.textContent || spotifyStatusEl.textContent === '—') {
    spotifyStatusEl.textContent = 'Not connected. Use the setup steps above to get a Client ID.'
  }
  syncSpotifyButtons()
  syncPlaybackControls()

  autoDetectOn = await getAutoDetect()
  autoDetectInput.checked = autoDetectOn

  if (e2e?.get('e2e') === '1') {
    const e2eToken = e2e.get('spotifyToken')
    const e2eClientId = e2e.get('spotifyClientId')
    if (e2eToken && e2eClientId) {
      spotifyClientId = e2eClientId
      spotifyClientIdInput.value = e2eClientId
      spotifyTokens = {
        accessToken: e2eToken,
        refreshToken: 'e2e-refresh',
        expiresAt: Date.now() + 3_600_000,
      }
      spotifyStatusEl.textContent = 'Connected ✓'
      spotifyStatusEl.style.color = '#1a8d3a'
      syncSpotifyButtons()
    }
    if (e2e.get('autodetect') === '1' && canEnableAutoDetect(Boolean(spotifyTokens))) {
      autoDetectOn = true
      autoDetectInput.checked = true
    }
  }

  if (autoDetectOn && canEnableAutoDetect(Boolean(spotifyTokens))) {
    startAutoDetect()
  } else if (autoDetectOn) {
    autoDetectOn = false
    autoDetectInput.checked = false
    void setAutoDetect(false)
    autoStatus.textContent = 'Connect Spotify to enable auto-detect.'
  }
  syncPlaybackControls()

  if (!even) {
    status.textContent = playbackStatusHint(
      Boolean(song),
      'Running outside the Even runtime — browser preview only.',
      idlePlaybackContext(),
    )
    logUiSnapshot()
    await paint()
    await maybeE2eAutoload(e2e)
    await maybeE2eSearch(e2e)
    await maybeE2eUi(e2e)
    return
  }

  status.textContent = playbackStatusHint(Boolean(song), 'Glasses connected.', idlePlaybackContext())
  even.onTap(onTap)
  even.onSwipe(onSwipe)
  even.onDoubleTap(onDoubleTap)
  even.onMenuSelect(onMenuSelect)
  even.onForeground(() => { void paint() })
  even.onLongPress(() => { maybeE2eOauthReload(e2e) })

  // Start a render loop even before a song loads, so the dev preview / state
  // log emits regular ticks the regression script can latch onto.
  if (!renderTimer) renderTimer = setInterval(() => void paint(), RENDER_TICK_MS)

  logUiSnapshot()
  await paint()
  await maybeE2eAutoload(e2e)
  await maybeE2eSearch(e2e)
  await maybeE2eUi(e2e)
}

async function maybeE2eAutoload(e2e: URLSearchParams | null): Promise<void> {
  if (!e2e || e2e.get('e2e') !== '1' || e2e.get('autoload') !== '1') return
  artistInput.value = e2e.get('artist') ?? ''
  trackInput.value = e2e.get('track') ?? ''
  await loadFromInputs()
}

function maybeE2eOauthReload(e2e: URLSearchParams | null): void {
  if (!e2e || e2e.get('e2e') !== '1' || e2e.get('reloadOnLongPress') !== '1') return
  const next = new URL(window.location.href)
  next.searchParams.delete('reloadOnLongPress')
  next.searchParams.delete('persistSpotify')
  next.searchParams.set('code', e2e.get('oauthCode') || 'e2e-oauth-code')
  next.searchParams.set('oauthReload', '1')
  if (e2e.get('autoloadAfterReload') === '1') {
    next.searchParams.set('autoload', '1')
    next.searchParams.set('artist', e2e.get('artist') || 'Fixture')
    next.searchParams.set('track', e2e.get('track') || 'Synced Song')
  }
  // eslint-disable-next-line no-console
  console.log(`[lyricsglow:e2e] oauth-reload ${next.pathname}${next.search}`)
  window.location.href = next.toString()
}

async function maybeE2eUi(e2e: URLSearchParams | null): Promise<void> {
  if (!e2e || e2e.get('e2e') !== '1') return
  if (e2e.get('clickPlay') === '1') playBtn.click()
  if (e2e.get('clickRestart') === '1') resetBtn.click()
  if (e2e.get('clickDisconnect') === '1') spotifyDisconnectBtn.click()
  if (e2e.get('clickConnect') === '1') spotifyConnectBtn.click()
  if (e2e.get('copyRedirect') === '1') {
    spotifyCopyBtn.click()
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  if (e2e.get('toggleAutodetect') === '1') {
    autoDetectInput.checked = true
    autoDetectInput.dispatchEvent(new Event('change', { bubbles: true }))
  }
  if (e2e.get('idleToggle') === '1') {
    await new Promise(resolve => setTimeout(resolve, 900))
    autoDetectInput.checked = true
    autoDetectInput.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 900))
    autoDetectInput.checked = false
    autoDetectInput.dispatchEvent(new Event('change', { bubbles: true }))
  }
}

async function maybeE2eSearch(e2e: URLSearchParams | null): Promise<void> {
  if (!e2e || e2e.get('e2e') !== '1') return
  const query = e2e.get('search')
  if (!query) return
  songSearchInput.value = query
  syncSearchClearButton()
  songSearchInput.dispatchEvent(new Event('input', { bubbles: true }))
  if (e2e.get('searchEnter') === '1') {
    songSearchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  }
  if (e2e.get('pickSynced') !== '1') return
  const started = Date.now()
  while (Date.now() - started < 8_000) {
    const synced = searchResultsEl.querySelector<HTMLButtonElement>('button.search-hit[data-synced="1"]')
    if (synced) {
      synced.click()
      return
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

void bootstrap().catch(err => {
  // eslint-disable-next-line no-console
  console.error('[lyricsglow] bootstrap threw:', err?.message ?? err, err?.stack)
})
