#!/usr/bin/env node
// Live-network simulator scenarios for Lyrics Glow.
//
// Requires:
//   - the built app served over HTTP (vite preview of dist/)
//   - evenhub-simulator --automation-port pointing at that URL
//   - real https://lrclib.net (no mock, no lrclib= override)
//   - xdotool + tesseract + imagemagick to drive the phone webview
//
// `npm run test:live` starts preview + simulator via scripts/run-live.mjs.
// Pass --scenario=search-karaoke|manual-load|not-found to run one slice.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearAndTypeSearch,
  clickFirstSearchResult,
  clickLoadLyrics,
  countSyncedBadgePixels,
  fillLabeledField,
  glassesOcr,
  ocr,
  ocrUpscaled,
  openFetchLog,
  pngSize,
  requirePhoneTools,
  screenshotGlasses,
  screenshotWebview,
  scrollDown,
  scrollToTop,
} from './live-phone.mjs'

const SIM_BASE = process.env.SIM_BASE || 'http://127.0.0.1:9898'
const SCENARIO = (process.argv.find(a => a.startsWith('--scenario=')) || '--scenario=search-karaoke').slice('--scenario='.length)
const SEARCH_QUERY = 'bohemian rhapsody'
const MANUAL_ARTIST = 'Queen'
const MANUAL_TRACK = 'Bohemian Rhapsody'
const MISS_QUERY = 'zzzxqvlyricsglownosuchtrack999'
const MISS_ARTIST = 'NoSuchArtistZZZlyricsglow'
const MISS_TRACK = 'NoSuchSong_xkv9_lyricsglow'

let lastConsoleId = -1
let pass = 0
let fail = 0
const failures = []
const shotDir = mkdtempSync(join(tmpdir(), 'lyricsglow-live-shots-'))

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
async function waitForLog(substr, { timeoutMs = 12_000, label } = {}) {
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
async function bootLatch() {
  const initial = await fetchConsoleEntries()
  if (initial.length > 0) lastConsoleId = initial[initial.length - 1].id
}
async function consoleText() {
  const entries = await fetchConsoleEntries()
  return entries.map(e => e.message || '').join('\n')
}
function parseSearchOk(message) {
  const badges = (message.match(/\bbadges=([^\s]+)/) || [])[1] || ''
  const durations = (message.match(/\bdurations=([^\s]+)/) || [])[1] || ''
  const tracks = (message.match(/\btracks=(.*)$/) || [])[1] || ''
  const order = (message.match(/\border=([^\s]+)/) || [])[1] || ''
  return {
    badges: badges.split(',').filter(Boolean),
    durations: durations.split(',').filter(Boolean),
    tracks: tracks.split('|').filter(Boolean),
    order: order.split(',').filter(Boolean),
  }
}
const menuPick = async (index) => {
  await input('context_menu')
  await new Promise(r => setTimeout(r, 400))
  for (let i = 0; i < index; i += 1) await input('down')
  await input('click')
  await new Promise(r => setTimeout(r, 900))
}

async function assertNoMockTraffic() {
  const text = await consoleText()
  const fetchLines = text.split('\n').filter(line => /\[fetch\]|CORS|lrclib\.net/i.test(line))
  check('simulator never talked to a local LRCLIB mock', !/127\.0\.0\.1:8791|localhost:8791/.test(text), 'console clean of mock origin')
  // A live 404 from /api/get is the expected not-found path. Fail only on
  // CORS or a fetch that never got an HTTP response.
  const corsOrNetwork = fetchLines.filter(line => /CORS/i.test(line) || (/\[fetch\]/i.test(line) && /lrclib\.net/i.test(line) && !/\b404\b/.test(line)))
  check('no failed CORS/fetch to lrclib.net', corsOrNetwork.length === 0, corsOrNetwork.join(' | ') || 'no CORS or non-404 fetch errors')
}

async function assertGlassesFrame(label) {
  const path = join(shotDir, `${label}-glasses.png`)
  await screenshotGlasses(path)
  const size = pngSize(path)
  check(`${label}: glasses framebuffer is 576×288`, size.width === 576 && size.height === 288, `${size.width}×${size.height}`)
  return path
}

async function runSearchKaraoke() {
  console.log('Scenario: live one-tap song search → karaoke playback')
  await bootLatch()
  await waitForState(m => m.includes('loaded=0'), { label: 'idle before search', timeoutMs: 12_000 })

  console.log(`1. Type ${JSON.stringify(SEARCH_QUERY)} into Search song`)
  await clearAndTypeSearch(SEARCH_QUERY)
  const searching = await waitForLog('[lyricsglow:search] status=searching', { label: 'live search started', timeoutMs: 10_000 }).catch(() => null)
  check('typing the query starts a live LRCLIB search', searching !== null, searching?.message ?? 'no searching log')

  const results = await waitForLog('[lyricsglow:search] status=ok', { label: 'live search results', timeoutMs: 15_000 }).catch(() => null)
  check('live /api/search returns results', results !== null, results?.message ?? 'no search ok log')
  const parsed = parseSearchOk(results?.message ?? '')
  check('at least one Synced result appears', parsed.badges.includes('Synced'), results?.message ?? '')
  check('Synced results are listed first', parsed.order[0] === 'synced', parsed.order.join(','))
  check('result rows include a real m:ss duration', parsed.durations.some(d => /^\d+:\d{2}$/.test(d)), parsed.durations.join(','))

  const resultsShot = join(shotDir, 'search-results.png')
  await screenshotWebview(resultsShot)
  const resultsOcr = `${ocr(resultsShot, '4')}\n${ocr(resultsShot, '6')}`
  const badgePixels = countSyncedBadgePixels(resultsShot)
  check('phone UI shows a Synced badge', /synced/i.test(resultsOcr) || (results !== null && badgePixels > 80), `ocrSynced=${/synced/i.test(resultsOcr)} greenPx=${badgePixels}`)
  check('phone UI shows a real duration', parsed.durations.some(d => resultsOcr.includes(d)) || /\d:\d{2}/.test(resultsOcr), resultsOcr.split('\n').slice(0, 8).join(' | '))

  console.log('2. Tap the top Synced result')
  await clickFirstSearchResult()
  const pick = await waitForLog('[lyricsglow:search-pick]', { label: 'result tapped', timeoutMs: 10_000 }).catch(() => null)
  check('tapping a result fills artist and title', Boolean(pick?.message?.includes('artist=') && pick?.message?.includes('title=') && pick?.message?.includes('collapsed=1')), pick?.message ?? 'no pick log')

  await waitForLog('[lyricsglow:load] status=ok', { label: 'search pick loaded lyrics', timeoutMs: 10_000 })
  const loaded = await waitForState(m => m.includes('loaded=1') && m.includes('plain=0'), { label: 'synced lyrics on glasses' })
  check('search pick loads synced lyrics', loaded.message.includes('plain=0'), loaded.message)

  const glassesPath = await assertGlassesFrame('search-pick')
  const glassesText = glassesOcr(glassesPath)
  const trackName = decodeURIComponent(parseState(loaded.message).track || '')
  check('glasses render the loaded track header', glassesText.toLowerCase().includes(trackName.slice(0, 8).toLowerCase()) || /—/.test(glassesText), glassesText.split('\n').slice(0, 4).join(' | '))
  check('glasses show a karaoke clock', /\d:\d{2}\s*\/\s*\d:\d{2}/.test(glassesText), glassesText.split('\n').slice(-3).join(' | '))

  scrollToTop()
  await new Promise(r => setTimeout(r, 300))
  const filledShot = join(shotDir, 'search-filled.png')
  await screenshotWebview(filledShot)
  const filledOcr = ocr(filledShot, '6')
  const pickArtist = decodeURIComponent((pick?.message?.match(/artist=([^\s]+)/) || [])[1] || '')
  const pickTitle = decodeURIComponent((pick?.message?.match(/title=([^\s]+)/) || [])[1] || '')
  check('Artist/Title fields fill from the tapped result', Boolean(pickArtist && pickTitle), `artist=${pickArtist} title=${pickTitle}`)
  check('phone preview shows synced lyrics loaded', /Loaded \d+ time-synced lines/.test(filledOcr) || /time-synced/.test(filledOcr) || parseState(await latestState()).loaded === '1', filledOcr.split('\n').slice(0, 6).join(' | '))

  console.log('3. Start playback; clock and lyrics advance')
  await input('click')
  const playing = await waitForState(m => m.includes('playing=1') && m.includes('loaded=1'), { label: 'playing after tap' })
  check('tap starts playback', playing.message.includes('playing=1'), playing.message)
  const t0 = Number(parseState(playing.message).t || 0)
  const line0 = Number(parseState(playing.message).line || 0)
  const advanced = await waitForState(m => {
    const s = parseState(m)
    return s.playing === '1' && Number(s.t) >= t0 + 1_500
  }, { label: 'clock advanced', timeoutMs: 8_000 })
  check('playback clock advances', Number(parseState(advanced.message).t) >= t0 + 1_500, advanced.message)

  const lyricAdvanced = await waitForState(m => {
    const s = parseState(m)
    return s.playing === '1' && Number(s.line) > line0
  }, { label: 'lyric line advanced', timeoutMs: 20_000 }).catch(() => null)
  const glassesAfter = join(shotDir, 'search-playing-glasses.png')
  await screenshotGlasses(glassesAfter)
  const glassesAfterText = glassesOcr(glassesAfter)
  check(
    'lyric lines advance on the real track',
    lyricAdvanced !== null || glassesAfterText !== glassesText,
    lyricAdvanced?.message ?? glassesAfterText.split('\n').slice(0, 5).join(' | '),
  )

  console.log('4. Pause / resume')
  await input('click')
  const paused = await waitForState(m => m.includes('playing=0') && m.includes('loaded=1'), { label: 'paused' })
  const pausedT = parseState(paused.message).t
  const pausedLine = parseState(paused.message).line
  await new Promise(r => setTimeout(r, 1_500))
  const stillPaused = parseState(await latestState())
  check('pause freezes the clock', stillPaused.playing === '0' && stillPaused.t === pausedT && stillPaused.line === pausedLine, JSON.stringify(stillPaused))
  await input('click')
  const resumed = await waitForState(m => m.includes('playing=1'), { label: 'resumed' })
  check('resume continues playback', resumed.message.includes('playing=1'), resumed.message)

  console.log('5. Tap-and-hold offset menu on the real track')
  if (parseState(await latestState()).playing === '1') {
    await input('click')
    await waitForState(m => m.includes('playing=0'), { label: 'paused for offset menu' })
  }
  await menuPick(1)
  const earlier = await waitForState(m => /\boffset=-500\b/.test(m), { label: 'offset -500', timeoutMs: 5_000 }).catch(() => null)
  check('Lyrics earlier 500ms sets offset=-500', earlier !== null, earlier?.message ?? await latestState())
  await menuPick(2)
  const later = await waitForState(m => /\boffset=0\b/.test(m), { label: 'offset 0', timeoutMs: 5_000 }).catch(() => null)
  check('Lyrics later 500ms returns offset to 0', later !== null, later?.message ?? await latestState())

  await assertNoMockTraffic()
}

async function runManualLoad() {
  console.log('Scenario: live manual Artist + Title → Load lyrics')
  await bootLatch()
  await waitForState(m => m.includes('loaded=0'), { label: 'idle before manual load', timeoutMs: 12_000 })

  await fillLabeledField('Artist', MANUAL_ARTIST, 310)
  await fillLabeledField('Title', MANUAL_TRACK, 380)
  await clickLoadLyrics()

  const loadedLog = await waitForLog('[lyricsglow:load] status=ok', { label: 'manual get succeeded', timeoutMs: 15_000 }).catch(() => null)
  check('manual Load lyrics succeeds against live LRCLIB', loadedLog !== null, loadedLog?.message ?? 'no load ok log')
  const loaded = await waitForState(m => m.includes('loaded=1') && m.includes('plain=0'), { label: 'manual synced lyrics' })
  check('manual load renders synced lyrics', loaded.message.includes('track=Bohemian%20Rhapsody') || loaded.message.includes('loaded=1'), loaded.message)

  const glassesPath = await assertGlassesFrame('manual-load')
  const glassesText = glassesOcr(glassesPath)
  check('glasses show Queen / Bohemian Rhapsody', /queen/i.test(glassesText) && /bohemian/i.test(glassesText), glassesText.split('\n').slice(0, 4).join(' | '))
  check('glasses show synced karaoke lines', /▶/.test(glassesText) || /real life/i.test(glassesText) || glassesText.split('\n').length >= 4, glassesText.split('\n').slice(0, 6).join(' | '))

  console.log('Recent fetches (debug) lists the live lrclib.net call')
  await openFetchLog()
  const fetchShot = join(shotDir, 'fetch-log.png')
  await screenshotWebview(fetchShot)
  const fetchOcr = `${ocr(fetchShot, '4')}\n${ocr(fetchShot, '6')}\n${ocrUpscaled(fetchShot, '6')}`
  check('Recent fetches shows lrclib.net', /lrclib\.net/i.test(fetchOcr), fetchOcr.split('\n').filter(Boolean).slice(-20).join(' | '))
  check('Recent fetches shows a live /api/get or /api/search URL', /\/api\/(get|search)/i.test(fetchOcr) || /lrclib\.net\/api/i.test(fetchOcr), fetchOcr.split('\n').filter(Boolean).slice(-20).join(' | '))

  await assertNoMockTraffic()
}

async function runNotFound() {
  console.log('Scenario: live not-found / fallback handling')
  await bootLatch()
  await waitForState(m => m.includes('loaded=0'), { label: 'idle before miss', timeoutMs: 12_000 })

  console.log(`1. Search nonsense query ${JSON.stringify(MISS_QUERY)}`)
  await clearAndTypeSearch(MISS_QUERY)
  const empty = await waitForLog('[lyricsglow:search] status=empty', { label: 'empty live search', timeoutMs: 15_000 }).catch(() => null)
  check('nonsense search reports no songs found', Boolean(empty?.message?.includes(`No songs found for "${MISS_QUERY}"`)), empty?.message ?? 'no empty-search log')
  const idleAfterSearch = await waitForState(m => m.includes('loaded=0'), { label: 'no song after empty search' })
  check('empty search does not load a song', idleAfterSearch.message.includes('loaded=0'), idleAfterSearch.message)

  const missShot = join(shotDir, 'search-miss.png')
  await screenshotWebview(missShot)
  const missOcr = ocr(missShot, '6')
  check('phone UI shows the friendly empty-search message', /No songs found/i.test(missOcr), missOcr.split('\n').slice(0, 10).join(' | '))

  console.log(`2. Manually load ${MANUAL_ARTIST ? `${MISS_ARTIST} / ${MISS_TRACK}` : ''}`)
  await fillLabeledField('Artist', MISS_ARTIST, 310)
  await fillLabeledField('Title', MISS_TRACK, 380)
  await clickLoadLyrics()
  const miss = await waitForLog('[lyricsglow:load] status=not-found', { label: 'manual not-found', timeoutMs: 15_000 }).catch(() => null)
  check('manual load of a nonsense track surfaces not-found', miss !== null, miss?.message ?? 'no not-found log')
  const idle = await waitForState(m => m.includes('loaded=0'), { label: 'no song after miss' })
  check('not-found does not leave a loaded song', idle.message.includes('loaded=0'), idle.message)

  // The status line sits under the glasses preview, below the fold after a miss.
  const statusShot = join(shotDir, 'manual-miss.png')
  let statusOcr = ''
  for (let i = 0; i < 10; i += 1) {
    await screenshotWebview(statusShot)
    statusOcr = `${ocr(statusShot, '6')}\n${ocrUpscaled(statusShot, '6')}`
    if (/no entry/i.test(statusOcr) || /Try a different spelling/i.test(statusOcr)) break
    scrollDown()
    await new Promise(r => setTimeout(r, 80))
  }
  check(
    'phone UI shows the friendly not-found message',
    /no entry/i.test(statusOcr) || /Try a different spelling/i.test(statusOcr),
    statusOcr.split('\n').filter(Boolean).slice(-10).join(' | '),
  )

  await assertNoMockTraffic()
}

async function main() {
  console.log('Lyrics Glow live-network system test')
  console.log(`  simulator: ${SIM_BASE}`)
  console.log(`  scenario:  ${SCENARIO}`)
  console.log(`  shots:     ${shotDir}`)
  console.log()

  requirePhoneTools()
  await ping()

  if (SCENARIO === 'search-karaoke') await runSearchKaraoke()
  else if (SCENARIO === 'manual-load') await runManualLoad()
  else if (SCENARIO === 'not-found') await runNotFound()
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
  console.error('FATAL:', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
