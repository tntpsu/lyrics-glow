#!/usr/bin/env node
// Boot the built Lyrics Glow app, the Even Hub simulator, and run live
// customer flows against real https://lrclib.net. No LRCLIB mock.
// Used by `npm run test:live`. Normal PR CI keeps `npm run test:e2e`.

import { spawn, execSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync } from 'node:fs'

const APP_PORT = 4173
const SIM_PORT = 9898
const APP_BASE = `http://127.0.0.1:${APP_PORT}`
const LIVE_GET = 'https://lrclib.net/api/get?artist_name=Queen&track_name=Bohemian+Rhapsody'

const children = []

function start(command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...extraEnv },
  })
  child.stdout.on('data', d => process.stdout.write(d))
  child.stderr.on('data', d => process.stderr.write(d))
  children.push(child)
  return child
}

async function waitFor(url, label, timeoutMs = 20_000, child = null) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (child && child.exitCode !== null) {
      throw new Error(`${label} exited early with code ${child.exitCode}`)
    }
    try {
      const r = await fetch(url)
      if (r.ok || r.status === 404) return
    } catch {
      // retry
    }
    await delay(200)
  }
  throw new Error(`timed out waiting for ${label} at ${url}`)
}

function killSimulators() {
  try {
    execSync('pkill -f evenhub-simulator || true', { stdio: 'ignore' })
  } catch {
    // pkill returns 1 when nothing matched
  }
}

function killAll() {
  killSimulators()
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM')
  }
}

async function waitForPortFree(port, timeoutMs = 8_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/ping`)
    } catch {
      return
    }
    await delay(200)
  }
  throw new Error(`port ${port} still in use`)
}

async function probeLiveLrclib() {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 10_000)
  try {
    const r = await fetch(LIVE_GET, { signal: ctrl.signal, headers: { Accept: 'application/json' } })
    if (!r.ok) throw new Error(`live LRCLIB probe HTTP ${r.status}`)
    const body = await r.json()
    if (typeof body?.syncedLyrics !== 'string' || body.syncedLyrics.length < 50) {
      throw new Error('live LRCLIB probe returned no synced lyrics for Queen / Bohemian Rhapsody')
    }
    const acao = r.headers.get('access-control-allow-origin')
    if (!acao) throw new Error('live LRCLIB probe missing Access-Control-Allow-Origin')
    console.log(`Live LRCLIB probe ok — synced ${body.syncedLyrics.length} chars, CORS ${acao}`)
  } finally {
    clearTimeout(timer)
  }
}

function ensureDisplay() {
  if (process.env.DISPLAY) return
  if (process.env.LYRICSGLOW_LIVE_XVFB === '1') {
    throw new Error('xvfb-run did not set DISPLAY')
  }
  console.log('No DISPLAY; re-running under xvfb-run')
  const r = spawn('xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', process.execPath, ...process.argv.slice(1)], {
    stdio: 'inherit',
    env: { ...process.env, LYRICSGLOW_LIVE_XVFB: '1', LIBGL_ALWAYS_SOFTWARE: '1', WEBKIT_DISABLE_COMPOSITING_MODE: '1' },
  })
  r.on('exit', code => process.exit(code ?? 1))
  return true
}

async function runScenario(name) {
  console.log(`\n======== ${name} ========`)
  console.log(`  url: ${APP_BASE}/`)
  killSimulators()
  await waitForPortFree(SIM_PORT)
  const sim = start('node', [
    'node_modules/@evenrealities/evenhub-simulator/bin/index.js',
    '--automation-port', String(SIM_PORT),
    `${APP_BASE}/`,
  ], {
    LIBGL_ALWAYS_SOFTWARE: process.env.LIBGL_ALWAYS_SOFTWARE || '1',
    WEBKIT_DISABLE_COMPOSITING_MODE: process.env.WEBKIT_DISABLE_COMPOSITING_MODE || '1',
  })
  try {
    await waitFor(`http://127.0.0.1:${SIM_PORT}/api/ping`, 'simulator', 45_000, sim)
    await delay(3_000)
    const code = await new Promise((resolve) => {
      const test = spawn('node', ['scripts/live-system.mjs', `--scenario=${name}`], {
        stdio: 'inherit',
        env: { ...process.env, SIM_BASE: `http://127.0.0.1:${SIM_PORT}` },
      })
      test.on('exit', resolve)
    })
    if (code !== 0) throw new Error(`scenario ${name} failed`)
  } finally {
    sim.kill('SIGTERM')
    killSimulators()
    await waitForPortFree(SIM_PORT).catch(() => delay(800))
  }
}

async function main() {
  if (ensureDisplay()) return

  if (process.env.LRCLIB_BASE || process.env.MOCK_BASE) {
    throw new Error('test:live refuses LRCLIB_BASE/MOCK_BASE — it must hit real https://lrclib.net')
  }

  await probeLiveLrclib()

  console.log('Building the production app for the live simulator run')
  execSync('npm run build', { stdio: 'inherit' })
  if (!existsSync('dist/index.html')) throw new Error('dist/index.html missing after build')

  const preview = start('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'])
  await delay(400)
  if (preview.exitCode !== null) {
    throw new Error(`vite preview exited early with code ${preview.exitCode} (is port ${APP_PORT} already in use?)`)
  }
  await waitFor(APP_BASE, 'vite preview', 20_000, preview)

  const scenarios = ['search-karaoke', 'manual-load', 'not-found']
  let failed = false
  for (const name of scenarios) {
    try {
      await runScenario(name)
    } catch (err) {
      failed = true
      console.error(err instanceof Error ? err.message : String(err))
    }
  }

  killAll()
  process.exit(failed ? 1 : 0)
}

process.on('SIGINT', () => { killAll(); process.exit(1) })
process.on('SIGTERM', () => { killAll(); process.exit(1) })

main().catch(err => {
  console.error('FATAL:', err instanceof Error ? err.message : String(err))
  killAll()
  process.exit(1)
})
