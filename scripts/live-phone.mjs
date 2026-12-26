#!/usr/bin/env node
// Drive the Even Hub simulator phone webview the way a customer would:
// click fields, type, and tap search results. The official simulator
// automation API only injects glasses gestures, so live tests use
// xdotool against the "Browser" window plus OCR of /api/screenshot/webview.

import { execFileSync, spawnSync } from 'node:child_process'
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SIM_BASE = process.env.SIM_BASE || 'http://127.0.0.1:9898'

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts })
}

export function requirePhoneTools() {
  for (const bin of ['xdotool', 'tesseract', 'convert', 'xwininfo']) {
    const r = spawnSync('which', [bin], { encoding: 'utf8' })
    if (r.status !== 0) {
      throw new Error(`live tests need ${bin} on PATH (xdotool, tesseract-ocr, imagemagick)`)
    }
  }
  if (!process.env.DISPLAY) {
    throw new Error('live tests need DISPLAY (run under xvfb-run if headless)')
  }
}

export function findBrowserWindow() {
  const ids = run('xdotool', ['search', '--name', '^Browser$']).trim().split('\n').filter(Boolean)
  if (ids.length === 0) throw new Error('simulator Browser window not found')
  return ids[ids.length - 1]
}

export function browserGeometry(windowId = findBrowserWindow()) {
  // xdotool geometry includes the WM title bar; xwininfo absolute origin is the
  // 600×800 webview, which matches /api/screenshot/webview pixels 1:1.
  const info = run('xwininfo', ['-id', windowId])
  const absX = Number((info.match(/Absolute upper-left X:\s+(-?\d+)/) || [])[1])
  const absY = Number((info.match(/Absolute upper-left Y:\s+(-?\d+)/) || [])[1])
  const width = Number((info.match(/Width:\s+(\d+)/) || [])[1])
  const height = Number((info.match(/Height:\s+(\d+)/) || [])[1])
  if (![absX, absY, width, height].every(Number.isFinite)) {
    throw new Error(`could not read Browser window geometry:\n${info}`)
  }
  return { id: windowId, x: absX, y: absY, width, height }
}

export async function screenshotWebview(path) {
  const r = await fetch(`${SIM_BASE}/api/screenshot/webview`)
  if (!r.ok) throw new Error(`webview screenshot failed: ${r.status}`)
  const buf = Buffer.from(await r.arrayBuffer())
  writeFileSync(path, buf)
  return path
}

export async function screenshotGlasses(path) {
  const r = await fetch(`${SIM_BASE}/api/screenshot/glasses`)
  if (!r.ok) throw new Error(`glasses screenshot failed: ${r.status}`)
  const buf = Buffer.from(await r.arrayBuffer())
  writeFileSync(path, buf)
  return path
}

export function pngSize(path) {
  const buf = readFileSync(path)
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error(`${path} is not a PNG`)
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

export function ocr(path, psm = '6') {
  return run('tesseract', [path, 'stdout', '--psm', String(psm)], { stdio: ['ignore', 'pipe', 'ignore'] })
}

export function ocrTsv(path, psm = '6') {
  const raw = run('tesseract', [path, 'stdout', '--psm', String(psm), 'tsv'], { stdio: ['ignore', 'pipe', 'ignore'] })
  const rows = []
  for (const line of raw.split('\n').slice(1)) {
    const cols = line.split('\t')
    if (cols.length < 12) continue
    const text = cols[11]
    if (!text) continue
    rows.push({
      left: Number(cols[6]),
      top: Number(cols[7]),
      width: Number(cols[8]),
      height: Number(cols[9]),
      conf: Number(cols[10]),
      text,
    })
  }
  return rows
}

export function glassesOcr(pngPath) {
  const alpha = pngPath.replace(/\.png$/i, '-alpha.png')
  run('convert', [pngPath, '-alpha', 'extract', alpha])
  return ocr(alpha, '6')
}

export function countSyncedBadgePixels(pngPath) {
  // Synced badges are #1a8d3a. Count near-green pixels without adding a JS image dep.
  const raw = run('convert', [pngPath, '-format', '%c', 'histogram:info:-'])
  let count = 0
  for (const line of raw.split('\n')) {
    const m = line.trim().match(/^(\d+):.*?#([0-9A-Fa-f]{6})/)
    if (!m) continue
    const n = Number(m[1])
    const hex = m[2]
    const r = parseInt(hex.slice(0, 2), 16)
    const g = parseInt(hex.slice(2, 4), 16)
    const b = parseInt(hex.slice(4, 6), 16)
    if (g > 100 && g > r + 30 && g > b + 20 && r < 90) count += n
  }
  return count
}

function focusBrowser() {
  const geo = browserGeometry()
  run('xdotool', ['windowactivate', '--sync', geo.id])
  run('xdotool', ['windowfocus', '--sync', geo.id])
  return geo
}

export function clickRel(relX, relY) {
  const geo = focusBrowser()
  const x = Math.round(geo.x + relX)
  const y = Math.round(geo.y + relY)
  run('xdotool', ['mousemove', '--sync', String(x), String(y), 'click', '1'])
}

export function typeText(text) {
  focusBrowser()
  run('xdotool', ['type', '--delay', '25', '--', text])
}

export function key(...keys) {
  focusBrowser()
  run('xdotool', ['key', '--clearmodifiers', ...keys])
}

export function scrollDown(steps = 1) {
  focusBrowser()
  for (let i = 0; i < steps; i += 1) {
    run('xdotool', ['click', '5'])
  }
}

export function scrollToTop() {
  focusBrowser()
  clickRel(80, 40)
  key('ctrl+Home')
  // WebKit in the simulator sometimes ignores Home; wheel up is reliable.
  for (let i = 0; i < 12; i += 1) {
    run('xdotool', ['click', '4'])
  }
}

export async function withWebviewShot(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'lyricsglow-live-'))
  const path = join(dir, 'webview.png')
  await screenshotWebview(path)
  return fn(path)
}

export async function findLabel(text, { psm = '6' } = {}) {
  return withWebviewShot(async (path) => {
    const rows = ocrTsv(path, psm)
    const needle = text.toLowerCase()
    return rows.find(r => r.text.toLowerCase().includes(needle)) ?? null
  })
}

export async function clickLabel(text, { dy = 0, psm = '6' } = {}) {
  const hit = await findLabel(text, { psm })
  if (!hit) throw new Error(`could not find phone label ${JSON.stringify(text)}`)
  clickRel(hit.left + hit.width / 2, hit.top + hit.height / 2 + dy)
  return hit
}

export async function clickSearchField() {
  scrollToTop()
  await new Promise(r => setTimeout(r, 250))
  const hit = await withWebviewShot(async (path) => {
    const rows = ocrTsv(path, '6')
    return rows.find(r => /artist/i.test(r.text) && r.top > 150 && r.top < 280)
      ?? rows.find(r => r.text.toLowerCase() === 'search' && r.top > 140)
      ?? null
  })
  if (hit && /artist/i.test(hit.text)) clickRel(hit.left + 40, hit.top + hit.height / 2)
  else if (hit) clickRel(300, hit.top + 36)
  else clickRel(300, 200)
}

export async function clearAndTypeSearch(query) {
  await clickSearchField()
  await new Promise(r => setTimeout(r, 150))
  key('ctrl+a')
  key('BackSpace')
  await new Promise(r => setTimeout(r, 100))
  typeText(query)
}

export async function fillLabeledField(label, value, fallbackY) {
  scrollToTop()
  await new Promise(r => setTimeout(r, 200))
  const hit = await withWebviewShot(async (path) => {
    const rows = ocrTsv(path, '6')
    // Exact label case: the intro copy says "artist" / "title", and the
    // search placeholder also contains "artist". The form labels are "Artist" / "Title".
    return rows.find(r => r.text === label && r.top > 200) ?? null
  })
  if (hit) clickRel(300, hit.top + hit.height + 22)
  else clickRel(300, fallbackY)
  await new Promise(r => setTimeout(r, 120))
  key('ctrl+a')
  key('BackSpace')
  typeText(value)
}

function findDarkLoadButton(path) {
  // Load lyrics is a short near-black button on the left. The glasses preview
  // is also near-black (#111) but full-width and much taller, so keep only
  // button-height bands that are dark on the left and light on the right.
  // Tesseract y for the white-on-black label has landed ~90px too low here.
  const { width, height } = pngSize(path)
  const raw = run('convert', [path, '-depth', '8', 'rgb:-'], { encoding: 'buffer', maxBuffer: 8 * 1024 * 1024 })
  const darkRows = []
  for (let y = 280; y < height - 8; y += 1) {
    let leftDark = 0
    let rightDark = 0
    for (let x = 24; x < Math.min(280, width - 8); x += 1) {
      const i = (y * width + x) * 3
      if (raw[i] < 55 && raw[i + 1] < 55 && raw[i + 2] < 55) leftDark += 1
    }
    for (let x = Math.min(420, width - 8); x < width - 16; x += 1) {
      const i = (y * width + x) * 3
      if (raw[i] < 55 && raw[i + 1] < 55 && raw[i + 2] < 55) rightDark += 1
    }
    if (leftDark > 90 && rightDark < 40) darkRows.push(y)
  }
  if (darkRows.length < 8) return null
  let bestStart = darkRows[0]
  let bestEnd = darkRows[0]
  let runStart = darkRows[0]
  let prev = darkRows[0]
  const consider = (start, end) => {
    const h = end - start
    if (h < 18 || h > 56) return
    if (h > bestEnd - bestStart || bestEnd - bestStart > 56 || bestEnd - bestStart < 18) {
      bestStart = start
      bestEnd = end
    }
  }
  for (let i = 1; i <= darkRows.length; i += 1) {
    const y = darkRows[i]
    if (y === prev + 1) {
      prev = y
      continue
    }
    consider(runStart, prev)
    runStart = y
    prev = y
  }
  const bestH = bestEnd - bestStart
  if (bestH < 18 || bestH > 56) return null
  return { x: 150, y: Math.round((bestStart + bestEnd) / 2) }
}

export async function clickLoadLyrics() {
  focusBrowser()
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const hit = await withWebviewShot(async (path) => findDarkLoadButton(path))
    if (hit) {
      clickRel(hit.x, hit.y)
      return
    }
    run('xdotool', ['click', '5'])
    await new Promise(r => setTimeout(r, 120))
  }
  // Title is focused after fillLabeledField; Tab moves to Load lyrics.
  key('Tab')
  await new Promise(r => setTimeout(r, 120))
  key('Return')
}

export async function clickFirstSearchResult() {
  const dir = mkdtempSync(join(tmpdir(), 'lyricsglow-live-'))
  const path = join(dir, 'webview.png')
  await screenshotWebview(path)
  const rows = ocrTsv(path, '4')
  const duration = rows.find(r => /^\d+:\d{2}$/.test(r.text))
  if (duration) {
    clickRel(220, duration.top + duration.height / 2)
    return
  }
  const synced = rows.find(r => /synced/i.test(r.text))
  if (synced) {
    clickRel(220, synced.top + synced.height / 2)
    return
  }
  clickRel(300, 250)
}

export function ocrUpscaled(path, psm = '6') {
  const big = path.replace(/\.png$/i, '-2x.png')
  run('convert', [path, '-resize', '200%', '-colorspace', 'Gray', big])
  return ocr(big, psm)
}

export async function openFetchLog() {
  // The debug panel sits below the fold after a load. Expand it, then keep
  // scrolling until the URL rows are inside the 600×800 viewport.
  focusBrowser()
  clickRel(300, 400)
  for (let attempt = 0; attempt < 14; attempt += 1) {
    const visible = await withWebviewShot(async (path) => {
      const rows = ocrTsv(path, '6')
      return rows.find(r => /recent/i.test(r.text) || /fetches/i.test(r.text)) ?? null
    })
    if (visible) {
      clickRel(Math.min(220, visible.left + 20), visible.top + visible.height / 2)
      break
    }
    run('xdotool', ['click', '5'])
    await new Promise(r => setTimeout(r, 80))
  }
  await new Promise(r => setTimeout(r, 350))
  try {
    await clickLabel('Refresh')
  } catch {
    // Panel may already be expanded from a previous click.
  }
  await new Promise(r => setTimeout(r, 250))
  for (let i = 0; i < 10; i += 1) {
    const seen = await withWebviewShot(async (path) => {
      const text = `${ocr(path, '6')}\n${ocrUpscaled(path, '6')}`
      return /lrclib\.net/i.test(text) || /\/api\/(get|search)/i.test(text)
    })
    if (seen) return
    run('xdotool', ['click', '5'])
    await new Promise(r => setTimeout(r, 80))
  }
}
