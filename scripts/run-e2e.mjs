#!/usr/bin/env node
// Boot mock backends, Vite, and the Even Hub simulator, then run every
// regression scenario. Used by `npm run test:e2e` and CI.

import { spawn, execSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const MOCK_PORT = 8791
const APP_PORT = 5177
const SIM_PORT = 9898
const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}`
const APP_BASE = `http://127.0.0.1:${APP_PORT}`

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

function e2eUrl(params) {
  const q = new URLSearchParams({ e2e: '1', lrclib: MOCK_BASE, ...params })
  return `${APP_BASE}/?${q.toString()}`
}

async function resetMockCounts() {
  await fetch(`${MOCK_BASE}/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resetCounts: true }),
  })
}

async function runScenario(name, url) {
  console.log(`\n======== ${name} ========`)
  console.log(`  url: ${url}`)
  await resetMockCounts()
  // Fresh simulator process so each scenario gets a clean page load.
  // The npm wrapper does not always reap the native binary, so pkill first.
  killSimulators()
  await waitForPortFree(SIM_PORT)
  const sim = start('node', [
    'node_modules/@evenrealities/evenhub-simulator/bin/index.js',
    '--automation-port', String(SIM_PORT),
    url,
  ], {
    LIBGL_ALWAYS_SOFTWARE: process.env.LIBGL_ALWAYS_SOFTWARE || '1',
    WEBKIT_DISABLE_COMPOSITING_MODE: process.env.WEBKIT_DISABLE_COMPOSITING_MODE || '1',
  })
  try {
    await waitFor(`http://127.0.0.1:${SIM_PORT}/api/ping`, 'simulator', 45_000, sim)
    await delay(2_500)
    const code = await new Promise((resolve) => {
      const test = spawn('node', ['scripts/regression.mjs', `--scenario=${name}`], {
        stdio: 'inherit',
        env: { ...process.env, SIM_BASE: `http://127.0.0.1:${SIM_PORT}`, MOCK_BASE },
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
  start('node', ['scripts/mock-backends.mjs'], { MOCK_PORT: String(MOCK_PORT) })
  await waitFor(`${MOCK_BASE}/health`, 'mock backends')

  start('npx', ['vite', '--host', '127.0.0.1', '--port', String(APP_PORT), '--strictPort'])
  await waitFor(APP_BASE, 'vite')

  const scenarios = [
    ['smoke', e2eUrl({})],
    ['karaoke', e2eUrl({ autoload: '1', artist: 'Fixture', track: 'Synced Song' })],
    ['plain', e2eUrl({ autoload: '1', artist: 'Fixture', track: 'Plain Song' })],
    ['missing', e2eUrl({ autoload: '1', artist: 'Fixture', track: 'Missing Song' })],
    ['error', e2eUrl({ autoload: '1', artist: 'Fixture', track: 'Error Song' })],
    ['search', e2eUrl({ autoload: '1', artist: 'Fixture', track: 'Search Song' })],
    ['rate', e2eUrl({ autoload: '1', artist: 'Fixture', track: 'Rate Song' })],
    ['timeout', e2eUrl({ autoload: '1', artist: 'Fixture', track: 'Timeout Song', timeoutMs: '800' })],
    ['song-search', e2eUrl({ search: 'autocomplete fixture', pickSynced: '1' })],
    ['song-search-empty', e2eUrl({ search: 'no such song xyz', searchEnter: '1' })],
    ['song-search-rate', e2eUrl({ search: 'rate query', searchEnter: '1' })],
    ['song-search-timeout', e2eUrl({ search: 'timeout query', searchEnter: '1', timeoutMs: '800' })],
    ['spotify-setup', e2eUrl({ clickPlay: '1', clickRestart: '1', clickDisconnect: '1', clickConnect: '1', copyRedirect: '1' })],
    ['oauth-reload', e2eUrl({
      persistSpotify: '1',
      reloadOnLongPress: '1',
      autoloadAfterReload: '1',
      artist: 'Fixture',
      track: 'Synced Song',
      spotify: `${MOCK_BASE}/v1`,
      spotifyTokenUrl: `${MOCK_BASE}/api/token`,
      spotifyClientId: 'e2e-client',
      spotifyVerifier: 'e2e-verifier',
      oauthCode: 'e2e-oauth-code',
    })],
    ['spotify-idle', e2eUrl({
      idleToggle: '1',
      spotify: `${MOCK_BASE}/v1`,
      spotifyToken: 'e2e-token',
      spotifyClientId: 'e2e-client',
    })],
    ['autodetect', e2eUrl({
      autodetect: '1',
      spotify: `${MOCK_BASE}/v1`,
      spotifyToken: 'e2e-token',
      spotifyClientId: 'e2e-client',
    })],
  ]

  let failed = false
  for (const [name, url] of scenarios) {
    try {
      await runScenario(name, url)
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
