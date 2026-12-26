#!/usr/bin/env node
// End-to-end simulator regression for Lyrics Glow.
//
// Requires:
//   - Vite dev server (so e2e query hooks are active)
//   - evenhub-simulator with --automation-port
//   - scripts/mock-backends.mjs for song-loaded / auto-detect scenarios
//
// `npm run test:e2e` starts those processes via scripts/run-e2e.mjs.
// Pass --scenario=smoke|karaoke|plain|missing|error|search|rate|timeout|song-search|song-search-empty|song-search-rate|song-search-timeout|spotify-setup|oauth-reload|spotify-idle|autodetect to run one slice.

const SIM_BASE = process.env.SIM_BASE || 'http://127.0.0.1:9898'
const MOCK_BASE = process.env.MOCK_BASE || 'http://127.0.0.1:8791'
const SCENARIO = (process.argv.find(a => a.startsWith('--scenario=')) || '--scenario=smoke').slice('--scenario='.length)

let lastConsoleId = -1
let pass = 0
let fail = 0
const failures = []

async function ping() {
  const r = await fetch(`${SIM_BASE}/api/ping`)
  if (!r.ok) throw new Error(`simulator not reachable on ${SIM_BASE}`)
}
async function input(action) {
  const r = await fetch(`${SIM_BASE}/api/input`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }),
  })
  if (!r.ok) throw new Error(`input ${action} failed: ${r.status}`)
}
async function fetchConsoleEntries() {
  const r = await fetch(`${SIM_BASE}/api/console`)
  const body = await r.json()
  return body.entries ?? []
}
async function waitForState(predicate, { timeoutMs = 8_000, label } = {}) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const entries = await fetchConsoleEntries()
    const fresh = entries.filter(e => e.id > lastConsoleId)
    for (const e of fresh) {
      if (typeof e.message === 'string' && e.message.includes('[lyricsglow:state]') && predicate(e.message)) {
        lastConsoleId = e.id
        return e
      }
      if (e.id > lastConsoleId) lastConsoleId = e.id
    }
    await new Promise(r => setTimeout(r, 150))
  }
  throw new Error(`timed out waiting for state: ${label ?? '(unlabeled)'}`)
}
async function waitForLog(substr, { timeoutMs = 8_000, label } = {}) {
  // One-shot logs such as `[lyricsglow:load]` often fire during bootstrap,
  // before this script starts. Search the whole buffer, not only new ids.
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const entries = await fetchConsoleEntries()
    for (const e of entries) {
      if (typeof e.message === 'string' && e.message.includes(substr)) {
        if (e.id > lastConsoleId) lastConsoleId = e.id
        return e
      }
    }
    await new Promise(r => setTimeout(r, 150))
  }
  throw new Error(`timed out waiting for log: ${label ?? substr}`)
}
async function latestState() {
  const entries = await fetchConsoleEntries()
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i]
    if (typeof e.message === 'string' && e.message.includes('[lyricsglow:state]')) return e.message
  }
  return ''
}
function parseState(message) {
  const out = {}
  for (const part of message.replace('[lyricsglow:state]', '').trim().split(/\s+/)) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    out[part.slice(0, eq)] = part.slice(eq + 1)
  }
  return out
}
async function countStateLogs(durationMs) {
  const before = await fetchConsoleEntries()
  const startId = before.length > 0 ? before[before.length - 1].id : -1
  await new Promise(r => setTimeout(r, durationMs))
  const after = await fetchConsoleEntries()
  const fresh = after.filter(e => e.id > startId && typeof e.message === 'string' && e.message.includes('[lyricsglow:state]'))
  if (fresh.length > 0) lastConsoleId = Math.max(lastConsoleId, fresh[fresh.length - 1].id)
  return fresh.length
}
function check(label, condition, detail = '') {
  if (condition) {
    console.log(`  ✓ ${label}${detail ? ` — ${detail}` : ''}`)
    pass += 1
  } else {
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`)
    failures.push(label)
    fail += 1
  }
}
async function mockControl(body) {
  const r = await fetch(`${MOCK_BASE}/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error(`mock control failed: ${r.status}`)
  return r.json()
}
async function mockStats() {
  const r = await fetch(`${MOCK_BASE}/stats`)
  if (!r.ok) throw new Error(`mock stats failed: ${r.status}`)
  return r.json()
}
const menuPick = async (index) => {
  await input('context_menu')
  await new Promise(r => setTimeout(r, 400))
  for (let i = 0; i < index; i += 1) await input('down')
  await input('click')
  await new Promise(r => setTimeout(r, 900))
}

async function bootLatch() {
  const initial = await fetchConsoleEntries()
  if (initial.length > 0) lastConsoleId = initial[initial.length - 1].id
}

async function runSmoke() {
  console.log('Scenario: smoke (no song)')
  await bootLatch()

  console.log('1. App boots and idle-ticks')
  const idle = await waitForState(
    m => m.includes('loaded=0') && m.includes('playing=0'),
    { label: 'idle ticking with no song loaded' },
  )
  check('app boots and idle ticks', idle.message.includes('loaded=0'), idle.message)
  check('idle glasses hint asks to load a song', idle.message.includes('hint=load'), idle.message)

  const idleGlasses = await waitForLog('[lyricsglow:glasses] hint=Load a song on phone', { label: 'idle glasses hint', timeoutMs: 5_000 }).catch(() => null)
  check('idle glasses text says Load a song on phone', idleGlasses !== null, idleGlasses?.message ?? 'no idle glasses hint')

  const emptyUi = await waitForLog('[lyricsglow:ui] loaded=0', { label: 'empty phone UI snapshot', timeoutMs: 5_000 }).catch(() => null)
  check('phone Play/Restart/offset stay disabled with no song', Boolean(emptyUi?.message?.includes('play=disabled') && emptyUi?.message?.includes('restart=disabled') && emptyUi?.message?.includes('offset=disabled') && emptyUi?.message?.includes('hint=1')), emptyUi?.message ?? 'no ui snapshot')
  check('Spotify setup guide is expanded before a Client ID is saved', Boolean(emptyUi?.message?.includes('spotifyGuide=1') && emptyUi?.message?.includes('copy=1') && emptyUi?.message?.includes('redirect=')), emptyUi?.message ?? 'no ui snapshot')

  console.log('2. Render loop keeps producing state logs (sample 3s, expect ≥2)')
  const ticks = await countStateLogs(3_000)
  check('render loop keeps ticking', ticks >= 2, `${ticks} state logs in 3s`)

  console.log('3. Tap with no song loaded — no-op, state unchanged')
  await input('click')
  const afterTap = await waitForState(
    m => m.includes('loaded=0'),
    { label: 'state stays at loaded=0 after tap-without-song' },
  )
  check('tap with no song is a no-op', afterTap.message.includes('playing=0'), afterTap.message)
  check('tap with no song keeps the idle hint', afterTap.message.includes('hint=load'), afterTap.message)

  console.log('4. Swipe down with no song — no bias change (song-empty guard)')
  await input('down')
  const afterSwipe = await waitForState(
    m => m.includes('loaded=0'),
    { label: 'state stays at loaded=0 after swipe-without-song' },
  )
  check('swipe with no song is a no-op', afterSwipe.message.includes('bias=0'), afterSwipe.message)

  console.log('5. Menu "Lyrics earlier 500ms" moves the offset to -500')
  await menuPick(1)
  const earlier = await waitForState(m => /\boffset=-500\b/.test(m), { label: 'offset -500', timeoutMs: 5_000 }).catch(() => null)
  check('menu item 2 sets offset=-500', earlier !== null, earlier?.message ?? 'no offset=-500 tick')

  console.log('6. Menu "Lyrics later 500ms" brings the offset back to 0')
  await menuPick(2)
  const later = await waitForState(m => /\boffset=0\b/.test(m), { label: 'offset 0', timeoutMs: 5_000 }).catch(() => null)
  check('menu item 3 returns offset to 0', later !== null, later?.message ?? 'no offset=0 tick')

  console.log('7. Menu "Restart song" with no song loaded is a no-op and the loop keeps ticking')
  await menuPick(0)
  const afterRestart = await waitForState(m => m.includes('loaded=0'), { label: 'still idle after restart', timeoutMs: 5_000 }).catch(() => null)
  check('menu item 1 without a song leaves the app idle and alive', afterRestart !== null && afterRestart.message.includes('playing=0'), afterRestart?.message ?? 'no tick')

  console.log('8. Glasses double-tap with no song — exits the page, loop keeps ticking')
  await input('double_click')
  const stillTicking = await waitForState(
    m => m.includes('[lyricsglow:state]'),
    { label: 'state still ticking after double_click', timeoutMs: 3_000 },
  ).catch(() => null)
  check('app survives double-tap (no crash)', stillTicking !== null, stillTicking?.message ?? 'no further state tick')
}

async function runKaraoke() {
  console.log('Scenario: karaoke (manual load of a synced fixture)')
  await bootLatch()
  await waitForLog('[lyricsglow:load] status=ok', { label: 'synced song loaded', timeoutMs: 10_000 })
  const loaded = await waitForState(m => m.includes('loaded=1') && m.includes('plain=0'), { label: 'synced song on glasses' })
  check('synced song loads', loaded.message.includes('track=Synced%20Song') || loaded.message.includes('track=Synced'), loaded.message)
  check('loaded paused glasses hint is Tap: Resume', loaded.message.includes('hint=resume'), loaded.message)
  const pausedHint = await waitForLog('[lyricsglow:glasses] hint=Tap: Resume · Hold: Sync', { label: 'paused glasses hint', timeoutMs: 5_000 }).catch(() => null)
  check('paused glasses text says Tap: Resume · Hold: Sync', pausedHint !== null, pausedHint?.message ?? 'no paused hint')
  const loadedUi = await waitForLog('[lyricsglow:ui] loaded=1', { label: 'loaded phone UI snapshot', timeoutMs: 5_000 }).catch(() => null)
  check('phone Play/Restart/offset enable after lyrics load', Boolean(loadedUi?.message?.includes('play=enabled') && loadedUi?.message?.includes('restart=enabled') && loadedUi?.message?.includes('offset=enabled') && loadedUi?.message?.includes('hint=0') && loadedUi?.message?.includes('statusHint=0')), loadedUi?.message ?? 'no loaded ui snapshot')
  if (parseState(loaded.message).offset !== '0') {
    // Persisted offset from a previous simulator session would skew line asserts.
    for (let i = 0; i < 8 && parseState(await latestState()).offset !== '0'; i += 1) {
      const off = Number(parseState(await latestState()).offset)
      await menuPick(off < 0 ? 2 : 1)
    }
  }

  console.log('Play starts the clock and lyric lines advance')
  await input('click')
  const playing = await waitForState(m => m.includes('playing=1') && m.includes('loaded=1'), { label: 'playing after tap' })
  check('tap starts playback', playing.message.includes('playing=1'), playing.message)
  check('playing glasses hint is Tap: Pause', playing.message.includes('hint=pause'), playing.message)
  const playingHint = await waitForLog('[lyricsglow:glasses] hint=Tap: Pause · Hold: Sync', { label: 'playing glasses hint', timeoutMs: 5_000 }).catch(() => null)
  check('playing glasses text says Tap: Pause · Hold: Sync', playingHint !== null, playingHint?.message ?? 'no playing hint')
  const advanced = await waitForState(m => {
    const s = parseState(m)
    return s.playing === '1' && Number(s.line) >= 2
  }, { label: 'line advanced to >=2', timeoutMs: 8_000 })
  check('lyric lines advance on time', Number(parseState(advanced.message).line) >= 2, advanced.message)

  console.log('Pause freezes the line; resume continues')
  await input('click')
  const paused = await waitForState(m => m.includes('playing=0') && m.includes('loaded=1'), { label: 'paused' })
  const pausedLine = parseState(paused.message).line
  await new Promise(r => setTimeout(r, 1_500))
  const stillPaused = parseState(await latestState())
  check('pause stops playback', stillPaused.playing === '0' && stillPaused.line === pausedLine, `line=${stillPaused.line} playing=${stillPaused.playing}`)
  check('paused glasses hint returns to Tap: Resume', stillPaused.hint === 'resume', JSON.stringify(stillPaused))
  await input('click')
  const resumed = await waitForState(m => m.includes('playing=1'), { label: 'resumed' })
  check('resume continues playback', resumed.message.includes('playing=1'), resumed.message)

  console.log('Swipe bias and Center on clock')
  await input('click') // pause so bias is easy to observe
  await waitForState(m => m.includes('playing=0'), { label: 'paused for swipe' })
  await input('down')
  const biased = await waitForState(m => m.includes('bias=1'), { label: 'swipe down bias +1' })
  check('swipe down adds +1 line bias', biased.message.includes('bias=1'), biased.message)
  await input('up')
  const unbiased = await waitForState(m => m.includes('bias=0'), { label: 'swipe up clears bias' })
  check('swipe up returns bias to 0', unbiased.message.includes('bias=0'), unbiased.message)
  await input('down')
  await waitForState(m => m.includes('bias=1'), { label: 'bias before center' })
  await menuPick(3) // Center on clock
  const centered = await waitForState(m => m.includes('bias=0') && m.includes('loaded=1'), { label: 'center clears bias' })
  check('menu Center on clock clears bias', centered.message.includes('bias=0'), centered.message)

  console.log('Offset direction: Lyrics earlier advances the displayed line while paused')
  // Park near t≈0 by restarting, then apply -1000ms so the clock looks ahead to line 1.
  await menuPick(0) // Restart song
  await waitForState(m => {
    const s = parseState(m)
    return s.loaded === '1' && Number(s.t) < 400 && Number(s.line) <= 0
  }, { label: 'restart near t=0', timeoutMs: 5_000 })
  await menuPick(1) // earlier 500
  await menuPick(1) // earlier 500 more → -1000
  const earlierLine = await waitForState(m => {
    const s = parseState(m)
    return s.offset === '-1000' && Number(s.line) >= 1
  }, { label: 'negative offset shows a later lyric line', timeoutMs: 6_000 }).catch(() => null)
  check('Lyrics earlier makes a later line appear (offset sign)', earlierLine !== null, earlierLine?.message ?? await latestState())

  await menuPick(2)
  await menuPick(2)
  const restored = await waitForState(m => /\boffset=0\b/.test(m), { label: 'offset restored' })
  check('Lyrics later restores offset to 0', restored !== null, restored.message)

  console.log('Restart song resets the clock')
  await input('click')
  await waitForState(m => m.includes('playing=1'), { label: 'playing before restart' })
  await new Promise(r => setTimeout(r, 1_200))
  await menuPick(0)
  const restarted = await waitForState(m => {
    const s = parseState(m)
    return s.loaded === '1' && Number(s.t) < 800
  }, { label: 'restart resets t', timeoutMs: 5_000 })
  check('menu Restart song resets the clock', Number(parseState(restarted.message).t) < 800, restarted.message)

  console.log('Re-sync with auto-detect off reports the requirement and keeps ticking')
  await menuPick(4)
  const afterResync = await waitForState(m => m.includes('loaded=1'), { label: 'still loaded after resync without autodetect' })
  check('menu Re-sync without auto-detect leaves the song loaded', afterResync.message.includes('loaded=1'), afterResync.message)

  console.log('End of song stays on the last line')
  const beforeEnd = parseState(await latestState())
  if (beforeEnd.playing !== '1') await input('click')
  const last = await waitForState(m => {
    const s = parseState(m)
    return s.playing === '1' && Number(s.line) >= 6
  }, { label: 'reached last line', timeoutMs: 12_000 })
  check('end of song holds the last lyric line', Number(parseState(last.message).line) >= 6, last.message)

  console.log('Elapsed time clamps at the track duration instead of counting forever')
  await new Promise(r => setTimeout(r, 2_500))
  const afterEnd = parseState(await latestState())
  check('elapsed time clamps at the 8s track duration', Number(afterEnd.t) <= 8_000, JSON.stringify(afterEnd))
}

async function runPlain() {
  console.log('Scenario: plain-only lyrics fallback')
  await bootLatch()
  await waitForLog('[lyricsglow:load] status=ok', { label: 'plain song loaded', timeoutMs: 10_000 })
  const loaded = await waitForState(m => m.includes('loaded=1') && m.includes('plain=1'), { label: 'plain fallback' })
  check('plain-only lyrics load without time-sync', loaded.message.includes('plain=1'), loaded.message)
  await input('click')
  const afterTap = await waitForState(m => m.includes('loaded=1') && m.includes('plain=1'), { label: 'plain still shown after tap' })
  check('plain fallback stays loaded after tap', afterTap.message.includes('plain=1'), afterTap.message)
}

async function runMissing() {
  console.log('Scenario: LRCLIB not-found')
  await bootLatch()
  const miss = await waitForLog('[lyricsglow:load] status=not-found', { label: 'not-found', timeoutMs: 10_000 }).catch(() => null)
  check('manual load surfaces LRCLIB not-found', miss !== null, miss?.message ?? 'no not-found log')
  const idle = await waitForState(m => m.includes('loaded=0'), { label: 'no song after miss' })
  check('not-found does not leave a loaded song', idle.message.includes('loaded=0'), idle.message)
}

async function runError() {
  console.log('Scenario: LRCLIB HTTP error')
  await bootLatch()
  const err = await waitForLog('[lyricsglow:load] status=http', { label: 'http error', timeoutMs: 10_000 }).catch(() => null)
  check('manual load surfaces LRCLIB HTTP error', err !== null, err?.message ?? 'no http error log')
  const idle = await waitForState(m => m.includes('loaded=0'), { label: 'no song after http error' })
  check('HTTP error does not leave a loaded song', idle.message.includes('loaded=0'), idle.message)
}

async function runSearch() {
  console.log('Scenario: /api/search fallback when /api/get 404s')
  await bootLatch()
  await waitForLog('[lyricsglow:load] status=ok', { label: 'search fallback loaded', timeoutMs: 10_000 })
  const loaded = await waitForState(m => m.includes('loaded=1') && m.includes('plain=0'), { label: 'search song on glasses' })
  check('search fallback loads synced lyrics after get 404', loaded.message.includes('track=Search%20Song') || loaded.message.includes('track=Search'), loaded.message)
  const stats = await mockStats()
  check('search fallback called /api/search', (stats.lrclibSearches || 0) >= 1, `searches=${stats.lrclibSearches}`)
}

async function runRate() {
  console.log('Scenario: LRCLIB HTTP 429')
  await bootLatch()
  const err = await waitForLog('[lyricsglow:load] status=http', { label: 'rate limit', timeoutMs: 10_000 }).catch(() => null)
  check('manual load surfaces LRCLIB 429', err !== null, err?.message ?? 'no http error log')
  check('429 message is human-friendly', Boolean(err?.message?.includes('rate-limiting')), err?.message ?? 'no rate-limit detail')
  check('429 message does not dump the raw status', Boolean(err && !/HTTP 429/.test(err.message)), err?.message ?? '')
  const idle = await waitForState(m => m.includes('loaded=0'), { label: 'no song after 429' })
  check('429 does not leave a loaded song', idle.message.includes('loaded=0'), idle.message)
}

async function runTimeout() {
  console.log('Scenario: LRCLIB request timeout')
  await bootLatch()
  const err = await waitForLog('[lyricsglow:load] status=network', { label: 'timeout', timeoutMs: 10_000 }).catch(() => null)
  check('manual load surfaces LRCLIB timeout', err !== null, err?.message ?? 'no timeout log')
  check('timeout message is human-friendly', Boolean(err?.message?.includes('timed out')), err?.message ?? 'no timeout detail')
  check('timeout message does not dump abort text', Boolean(err && !/aborted/i.test(err.message)), err?.message ?? '')
  const idle = await waitForState(m => m.includes('loaded=0'), { label: 'no song after timeout' })
  check('timeout does not leave a loaded song', idle.message.includes('loaded=0'), idle.message)
}

async function runSongSearch() {
  console.log('Scenario: one-tap song search / autocomplete')
  await bootLatch()

  const searching = await waitForLog('[lyricsglow:search] status=searching', { label: 'search started', timeoutMs: 10_000 }).catch(() => null)
  check('typing a query starts LRCLIB search', searching !== null, searching?.message ?? 'no searching log')

  const results = await waitForLog('[lyricsglow:search] status=ok', { label: 'search results', timeoutMs: 10_000 }).catch(() => null)
  check('search results render', results !== null, results?.message ?? 'no search ok log')
  check('synced results appear ahead of plain results', Boolean(results?.message?.includes('order=synced,synced,plain')), results?.message ?? '')
  check('result rows include Synced and Plain badges', Boolean(results?.message?.includes('badges=Synced,Synced,Plain')), results?.message ?? '')
  check('result rows include formatted duration', Boolean(results?.message?.includes('durations=0:08,0:08,0:08')), results?.message ?? '')

  const statsAfterSearch = await mockStats()
  check('search called /api/search?q=', (statsAfterSearch.lrclibSearchQs || []).some(q => String(q).includes('autocomplete fixture')), JSON.stringify(statsAfterSearch.lrclibSearchQs))

  const pick = await waitForLog('[lyricsglow:search-pick]', { label: 'result tapped', timeoutMs: 10_000 }).catch(() => null)
  check('tapping a synced result fills artist and title', Boolean(pick?.message?.includes('artist=Fixture') && pick?.message?.includes('title=Synced%20Song') && pick?.message?.includes('collapsed=1')), pick?.message ?? 'no pick log')

  await waitForLog('[lyricsglow:load] status=ok', { label: 'search pick loaded lyrics', timeoutMs: 10_000 })
  const loaded = await waitForState(m => m.includes('loaded=1') && m.includes('plain=0'), { label: 'search song on glasses' })
  check('search pick loads synced lyrics onto the glasses', loaded.message.includes('track=Synced%20Song') || loaded.message.includes('track=Synced'), loaded.message)

  const statsAfterPick = await mockStats()
  check('search pick does not call /api/get', (statsAfterPick.lrclibGets || 0) === 0, `gets=${statsAfterPick.lrclibGets}`)

  await input('click')
  const playing = await waitForState(m => m.includes('playing=1') && m.includes('loaded=1'), { label: 'playing after search pick' })
  check('karaoke starts after one-tap search load', playing.message.includes('playing=1'), playing.message)
  const advanced = await waitForState(m => {
    const s = parseState(m)
    return s.playing === '1' && Number(s.line) >= 2
  }, { label: 'line advanced after search pick', timeoutMs: 8_000 })
  check('karaoke playback advances after search pick', Number(parseState(advanced.message).line) >= 2, advanced.message)
}

async function runSongSearchEmpty() {
  console.log('Scenario: song search with no matches')
  await bootLatch()
  const empty = await waitForLog('[lyricsglow:search] status=empty', { label: 'empty search', timeoutMs: 10_000 }).catch(() => null)
  check('empty search reports no songs found', Boolean(empty?.message?.includes('No songs found for "no such song xyz"')), empty?.message ?? 'no empty-search log')
  const idle = await waitForState(m => m.includes('loaded=0'), { label: 'no song after empty search' })
  check('empty search does not load a song', idle.message.includes('loaded=0'), idle.message)
}

async function runSongSearchRate() {
  console.log('Scenario: song search HTTP 429')
  await bootLatch()
  const err = await waitForLog('[lyricsglow:search] status=http', { label: 'search 429', timeoutMs: 10_000 }).catch(() => null)
  check('search UI surfaces LRCLIB 429', err !== null, err?.message ?? 'no search 429 log')
  check('search 429 message is human-friendly', Boolean(err?.message?.includes('rate-limiting')), err?.message ?? '')
  const idle = await waitForState(m => m.includes('loaded=0'), { label: 'no song after search 429' })
  check('search 429 does not load a song', idle.message.includes('loaded=0'), idle.message)
}

async function runSongSearchTimeout() {
  console.log('Scenario: song search timeout')
  await bootLatch()
  const err = await waitForLog('[lyricsglow:search] status=network', { label: 'search timeout', timeoutMs: 10_000 }).catch(() => null)
  check('search UI surfaces LRCLIB timeout', err !== null, err?.message ?? 'no search timeout log')
  check('search timeout message is human-friendly', Boolean(err?.message?.includes('timed out')), err?.message ?? '')
  const idle = await waitForState(m => m.includes('loaded=0'), { label: 'no song after search timeout' })
  check('search timeout does not load a song', idle.message.includes('loaded=0'), idle.message)
}

async function runSpotifySetup() {
  console.log('Scenario: Spotify Client ID setup guide and empty-control explanations')
  await bootLatch()

  const idle = await waitForState(m => m.includes('loaded=0') && m.includes('hint=load'), { label: 'idle before empty clicks' })
  check('spotify-setup boots with no song loaded', idle.message.includes('loaded=0'), idle.message)

  const ui = await waitForLog('[lyricsglow:ui] loaded=0', { label: 'empty UI snapshot', timeoutMs: 5_000 }).catch(() => null)
  check('setup guide, redirect URI, and Copy button are present', Boolean(ui?.message?.includes('spotifyGuide=1') && ui?.message?.includes('copy=1') && /redirect=http/.test(ui?.message ?? '')), ui?.message ?? 'no ui snapshot')

  const playClick = await waitForLog('[lyricsglow:ui-action] empty-playback', { label: 'empty Play explanation', timeoutMs: 6_000 }).catch(() => null)
  check('clicking Play with no song explains what to do next', Boolean(playClick?.message?.includes('Search or load a song first to start playback.')), playClick?.message ?? 'no empty-playback hint')

  const connectMiss = await waitForLog('[lyricsglow:ui-action] spotify-connect-missing', { label: 'connect without client id', timeoutMs: 5_000 }).catch(() => null)
  check('Connect without a Client ID explains the missing setup', connectMiss !== null, connectMiss?.message ?? 'no connect-missing log')

  const disconnectIdle = await waitForLog('[lyricsglow:ui-action] spotify-disconnect-idle', { label: 'disconnect while idle', timeoutMs: 5_000 }).catch(() => null)
  check('Disconnect while not connected explains that Spotify is idle', disconnectIdle !== null, disconnectIdle?.message ?? 'no disconnect-idle log')

  const copied = await waitForLog('[lyricsglow:spotify-copy]', { label: 'redirect URI copy', timeoutMs: 6_000 }).catch(() => null)
  check('Copy writes or selects the exact Redirect URI', Boolean(copied?.message?.includes('uri=http') && (copied?.message?.includes('ok=1') || copied?.message?.includes('selected=1'))), copied?.message ?? 'no copy log')
}

async function runOauthReload() {
  console.log('Scenario: Spotify OAuth callback reload keeps glasses + native storage alive')
  await bootLatch()

  const idle = await waitForState(m => m.includes('loaded=0') && m.includes('hint=load'), { label: 'idle before reload' })
  check('oauth-reload boots with no song loaded', idle.message.includes('loaded=0'), idle.message)

  console.log('Persist a non-zero offset in native storage before the reload')
  await menuPick(1)
  const earlier = await waitForState(m => /\boffset=-500\b/.test(m), { label: 'offset -500 before reload', timeoutMs: 5_000 }).catch(() => null)
  check('menu stores offset=-500 before the OAuth reload', earlier !== null, earlier?.message ?? 'no offset=-500 tick')

  console.log('Long-press reloads the WebView onto a mocked Spotify ?code= callback')
  await input('long_press')
  const reloadLog = await waitForLog('[lyricsglow:e2e] oauth-reload', { label: 'oauth reload navigation', timeoutMs: 6_000 }).catch(() => null)
  check('long-press starts the mocked OAuth callback reload', Boolean(reloadLog?.message?.includes('code=')), reloadLog?.message ?? 'no reload log')

  const rebuilt = await waitForLog('[lyricsglow:even] startup container returned', { label: 'rebuild after reload', timeoutMs: 10_000 }).catch(() => null)
  check('reload rebuilds the already-created glasses page', Boolean(rebuilt?.message?.includes('rebuilt page container')), rebuilt?.message ?? 'no rebuild log')

  await bootLatch()
  const restored = await waitForState(m => /\boffset=-500\b/.test(m), { label: 'offset restored after reload', timeoutMs: 10_000 }).catch(() => null)
  check('native storage restores offset=-500 after the OAuth reload', restored !== null, restored?.message ?? await latestState())

  const connected = await waitForLog('connected=1', { label: 'spotify connected after oauth reload', timeoutMs: 8_000 }).catch(() => null)
  check('mocked PKCE callback stores Spotify tokens after reload', Boolean(connected?.message?.includes('connected=1')), connected?.message ?? 'no connected=1 snapshot')

  await waitForLog('[lyricsglow:load] status=ok', { label: 'autoload after reload', timeoutMs: 10_000 })
  const loaded = await waitForState(m => m.includes('loaded=1') && m.includes('plain=0'), { label: 'song painted after reload', timeoutMs: 8_000 })
  check('glasses render lyrics after the OAuth reload', loaded.message.includes('loaded=1'), loaded.message)

  await input('click')
  const playing = await waitForState(m => m.includes('playing=1') && m.includes('loaded=1'), { label: 'tap works after reload' })
  check('glasses tap still drives playback after reload', playing.message.includes('playing=1'), playing.message)

  await menuPick(2)
  const later = await waitForState(m => /\boffset=0\b/.test(m), { label: 'offset 0 after reload', timeoutMs: 5_000 }).catch(() => null)
  check('contextual menu still works after the OAuth reload', later !== null, later?.message ?? 'no offset=0 tick')
}

async function runSpotifyIdle() {
  console.log('Scenario: Spotify idle copy while auto-detect is toggled')
  await bootLatch()
  await mockControl({ resetCounts: true, playing: false, track: '', artist: '', positionMs: 0, missingResolved: false, forceError: false })

  const idle = await waitForState(m => m.includes('loaded=0') && m.includes('hint=load'), { label: 'manual idle before auto-detect' })
  check('spotify-idle boots with no song loaded', idle.message.includes('loaded=0'), idle.message)

  const manualGlasses = await waitForLog('[lyricsglow:glasses] hint=Load a song on phone', { label: 'manual idle glasses hint', timeoutMs: 5_000 }).catch(() => null)
  check('manual idle glasses text says Load a song on phone', manualGlasses !== null, manualGlasses?.message ?? 'no manual idle glasses hint')

  const manualUi = await waitForLog('hintText=Search%20or%20load%20a%20song%20first%20to%20start%20playback.', { label: 'manual empty phone hint', timeoutMs: 5_000 }).catch(() => null)
  check('manual idle phone hint asks to search or load a song', Boolean(manualUi?.message?.includes('auto=0') && manualUi?.message?.includes('idle=load')), manualUi?.message ?? 'no manual ui snapshot')

  const turnedOn = await waitForLog('[lyricsglow:ui-action] autodetect on', { label: 'auto-detect toggled on', timeoutMs: 8_000 }).catch(() => null)
  check('enabling auto-detect with Spotify connected is accepted', Boolean(turnedOn?.message?.includes('connected=1')), turnedOn?.message ?? 'no autodetect on log')

  const spotifyGlasses = await waitForLog('[lyricsglow:glasses] hint=Play a song on Spotify', { label: 'spotify idle glasses hint', timeoutMs: 5_000 }).catch(() => null)
  check('enabling auto-detect updates the glasses idle screen', spotifyGlasses !== null, spotifyGlasses?.message ?? 'no spotify idle glasses hint')

  const spotifyUi = await waitForLog('hintText=Play%20a%20song%20on%20Spotify', { label: 'spotify empty phone hint', timeoutMs: 5_000 }).catch(() => null)
  check('enabling auto-detect updates the phone empty-state hint', Boolean(spotifyUi?.message?.includes('auto=1') && spotifyUi?.message?.includes('idle=spotify') && spotifyUi?.message?.includes('connected=1')), spotifyUi?.message ?? 'no spotify ui snapshot')

  const turnedOff = await waitForLog('[lyricsglow:ui-action] autodetect off', { label: 'auto-detect toggled off', timeoutMs: 8_000 }).catch(() => null)
  check('disabling auto-detect is accepted', turnedOff !== null, turnedOff?.message ?? 'no autodetect off log')

  const afterOff = await waitForState(m => m.includes('loaded=0') && m.includes('hint=load'), { label: 'idle after auto-detect off', timeoutMs: 5_000 }).catch(() => null)
  check('disabling auto-detect keeps the idle load token', afterOff !== null, afterOff?.message ?? 'no idle tick after disable')

  // The glasses log fires every paint. After disable, a fresh Load-a-song hint
  // must appear; search the buffer for a paint that follows the off action.
  const entries = await fetchConsoleEntries()
  const offId = turnedOff?.id ?? -1
  const restored = entries.find(e => e.id > offId && typeof e.message === 'string' && e.message.includes('[lyricsglow:glasses] hint=Load a song on phone'))
  check('disabling auto-detect restores Load a song on phone', Boolean(restored), restored?.message ?? 'no restored glasses hint')

  const restoredUi = entries.find(e => e.id > offId && typeof e.message === 'string' && e.message.includes('[lyricsglow:ui]') && e.message.includes('hintText=Search%20or%20load%20a%20song%20first%20to%20start%20playback.') && e.message.includes('auto=0'))
  check('disabling auto-detect restores the manual phone hint', Boolean(restoredUi), restoredUi?.message ?? 'no restored phone hint')
}

async function runAutodetect() {
  console.log('Scenario: Spotify auto-detect against mock Spotify + LRCLIB')
  await bootLatch()
  await mockControl({ resetCounts: true, playing: false, track: '', artist: '', positionMs: 0, missingResolved: false, forceError: false })

  const idle = await waitForState(m => m.includes('loaded=0'), { label: 'idle before playback', timeoutMs: 8_000 })
  check('auto-detect stays idle while nothing is playing', idle.message.includes('loaded=0'), idle.message)
  const idleGlasses = await waitForLog('[lyricsglow:glasses] hint=Play a song on Spotify', { label: 'auto-detect idle glasses hint', timeoutMs: 5_000 }).catch(() => null)
  check('auto-detect idle glasses ask to play a song on Spotify', idleGlasses !== null, idleGlasses?.message ?? 'no spotify idle glasses hint')
  const idleUi = await waitForLog('hintText=Play%20a%20song%20on%20Spotify', { label: 'auto-detect idle phone hint', timeoutMs: 5_000 }).catch(() => null)
  check('auto-detect idle phone hint says lyrics will appear automatically', Boolean(idleUi?.message?.includes('idle=spotify') && idleUi?.message?.includes('connected=1')), idleUi?.message ?? 'no auto-detect idle ui snapshot')

  console.log('Track change loads synced lyrics and starts playback')
  await mockControl({ playing: true, artist: 'Fixture', track: 'Synced Song', positionMs: 0 })
  await waitForLog('[lyricsglow:load] status=ok', { label: 'auto-loaded synced song', timeoutMs: 12_000 })
  const loaded = await waitForState(m => m.includes('loaded=1') && m.includes('playing=1') && m.includes('plain=0'), { label: 'auto-detect loaded song', timeoutMs: 8_000 })
  check('auto-detect loads the playing track', loaded.message.includes('loaded=1'), loaded.message)
  const loadedUi = await waitForLog('[lyricsglow:ui] loaded=1', { label: 'auto-detect phone UI snapshot', timeoutMs: 5_000 }).catch(() => null)
  check('phone empty-state hint hides after Spotify auto-detect load', Boolean(loadedUi?.message?.includes('play=enabled') && loadedUi?.message?.includes('hint=0') && loadedUi?.message?.includes('statusHint=0')), loadedUi?.message ?? 'no auto-detect ui snapshot')

  console.log('Track change to a second song')
  await mockControl({ playing: true, artist: 'Fixture', track: 'Next Song', positionMs: 0 })
  const next = await waitForState(m => m.includes('track=Next%20Song') && m.includes('loaded=1'), { label: 'second track loaded', timeoutMs: 12_000 })
  check('auto-detect follows a track change', next.message.includes('track=Next%20Song'), next.message)

  console.log('Failed lookup on track change clears stale lyrics and does not spam LRCLIB')
  await mockControl({ resetCounts: true, playing: true, artist: 'Fixture', track: 'Missing Song', positionMs: 0 })
  const cleared = await waitForState(m => m.includes('loaded=0'), { label: 'stale lyrics cleared after miss', timeoutMs: 12_000 })
  check('failed lookup clears the previous track lyrics', cleared.message.includes('loaded=0'), cleared.message)
  const afterFail = await mockStats()
  const missingKey = 'missing song|fixture'
  const hitsAfterFail = afterFail.lrclibByTrack[missingKey] || 0
  check('failed lookup hits LRCLIB get+search once', hitsAfterFail === 2, `hits=${hitsAfterFail}`)
  await new Promise(r => setTimeout(r, 4_000))
  const duringCooldown = await mockStats()
  const hitsDuring = duringCooldown.lrclibByTrack[missingKey] || 0
  check('failed lookup is not retried on every poll', hitsDuring === 2, `hits=${hitsDuring}`)
  const stillClear = parseState(await latestState())
  check('stale lyrics stay cleared during retry cooldown', stillClear.loaded === '0', JSON.stringify(stillClear))

  console.log('Retry after cooldown can succeed once LRCLIB recovers')
  await mockControl({ missingResolved: true })
  const retried = await waitForState(m => m.includes('loaded=1') && m.includes('track=Missing%20Song'), { label: 'retry succeeded', timeoutMs: 14_000 }).catch(() => null)
  check('failed lookup retries after cooldown', retried !== null, retried?.message ?? await latestState())

  console.log('Player pause pauses the karaoke clock')
  await mockControl({ playing: false })
  const paused = await waitForState(m => m.includes('playing=0') && m.includes('loaded=1'), { label: 'player pause', timeoutMs: 8_000 })
  check('player pause pauses karaoke', paused.message.includes('playing=0'), paused.message)

  console.log('Resume + drift correction (>2s)')
  await mockControl({ playing: true, artist: 'Fixture', track: 'Missing Song', positionMs: 500 })
  await waitForState(m => m.includes('playing=1') && m.includes('loaded=1'), { label: 'resumed after pause', timeoutMs: 10_000 })
  const beforeDrift = parseState(await latestState())
  const jumpTo = Number(beforeDrift.t || 0) + 5_000
  await mockControl({ positionMs: jumpTo })
  const afterDrift = await waitForState(m => {
    const s = parseState(m)
    return s.loaded === '1' && Number(s.t) >= jumpTo - 800
  }, { label: 'clock jumped forward after drift', timeoutMs: 8_000 }).catch(() => null)
  check('drift >2s re-anchors the clock', afterDrift !== null, afterDrift?.message ?? await latestState())
  check('re-anchor moves displayed time toward the player', afterDrift !== null && Number(parseState(afterDrift.message).t) >= Number(beforeDrift.t || 0) + 3_000, afterDrift?.message ?? await latestState())

  console.log('Re-sync to player reloads from the mock position')
  await mockControl({ positionMs: 1_000 })
  await menuPick(4)
  const resynced = await waitForState(m => m.includes('loaded=1'), { label: 'still loaded after resync', timeoutMs: 10_000 })
  check('menu Re-sync with auto-detect keeps a song loaded', resynced.message.includes('loaded=1'), resynced.message)

  console.log('End of song holds the last line')
  await mockControl({ playing: true, artist: 'Fixture', track: 'Synced Song', positionMs: 0 })
  await waitForState(m => m.includes('track=Synced%20Song') && m.includes('loaded=1'), { label: 'back to synced song', timeoutMs: 12_000 })
  const end = await waitForState(m => Number(parseState(m).line) >= 6, { label: 'last line', timeoutMs: 12_000 })
  check('auto-detect end of song holds the last line', Number(parseState(end.message).line) >= 6, end.message)
}

async function main() {
  console.log('Lyrics Glow regression test')
  console.log(`  simulator: ${SIM_BASE}`)
  console.log(`  scenario:  ${SCENARIO}`)
  console.log()

  await ping()

  if (SCENARIO === 'smoke') await runSmoke()
  else if (SCENARIO === 'karaoke') await runKaraoke()
  else if (SCENARIO === 'plain') await runPlain()
  else if (SCENARIO === 'missing') await runMissing()
  else if (SCENARIO === 'error') await runError()
  else if (SCENARIO === 'search') await runSearch()
  else if (SCENARIO === 'rate') await runRate()
  else if (SCENARIO === 'timeout') await runTimeout()
  else if (SCENARIO === 'song-search') await runSongSearch()
  else if (SCENARIO === 'song-search-empty') await runSongSearchEmpty()
  else if (SCENARIO === 'song-search-rate') await runSongSearchRate()
  else if (SCENARIO === 'song-search-timeout') await runSongSearchTimeout()
  else if (SCENARIO === 'spotify-setup') await runSpotifySetup()
  else if (SCENARIO === 'oauth-reload') await runOauthReload()
  else if (SCENARIO === 'spotify-idle') await runSpotifyIdle()
  else if (SCENARIO === 'autodetect') await runAutodetect()
  else throw new Error(`unknown scenario ${SCENARIO}`)

  console.log()
  console.log(`Result: ${pass} passed, ${fail} failed`)
  if (fail > 0) {
    console.log('Failures:')
    for (const f of failures) console.log(`  - ${f}`)
    process.exit(1)
  }
}

main().catch(err => {
  console.error('FATAL:', err.message)
  process.exit(1)
})
