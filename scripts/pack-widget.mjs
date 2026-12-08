import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function makeWidgetManifest(template, value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.href !== url.origin + '/status' || url.hostname.endsWith('.invalid')) {
    throw new Error('Use a phone-reachable HTTPS URL ending in /status, with no credentials or query.')
  }
  const manifest = structuredClone(template)
  manifest.data.endpoint = url.href
  manifest.data.request.url = url.href
  return manifest
}

function pack() {
  const value = process.env.LYRICS_WIDGET_URL
  if (!value) throw new Error('Set LYRICS_WIDGET_URL to the private HTTPS /status endpoint.')
  const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
  const widget = makeWidgetManifest(readJson('widget/manifest.json'), value)
  const app = { ...readJson('app.json'), min_app_version: '2.5.0' }
  const workspace = mkdtempSync(join(tmpdir(), 'even-widget-'))
  try {
    const dist = join(workspace, 'dist')
    const widgetDir = join(dist, 'widget')
    cpSync('dist', dist, { recursive: true })
    mkdirSync(widgetDir, { recursive: true })
    cpSync('widget/layout.json', join(widgetDir, 'layout.json'))
    writeFileSync(join(widgetDir, 'manifest.json'), JSON.stringify(widget))
    const appPath = join(workspace, 'app.json')
    writeFileSync(appPath, JSON.stringify(app))
    const executable = resolve('node_modules/.bin/evenhub')
    execFileSync(executable, ['pack', appPath, dist, '--sdk-ver', app.min_sdk_version, '-o', resolve('lyrics-glow-personal.ehpk')], { stdio: 'inherit' })
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) pack()
