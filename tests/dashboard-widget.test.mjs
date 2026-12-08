import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { makeWidgetManifest } from '../scripts/pack-widget.mjs'

const template = JSON.parse(readFileSync(new URL('../widget/manifest.json', import.meta.url), 'utf8'))
const layout = JSON.parse(readFileSync(new URL('../widget/layout.json', import.meta.url), 'utf8'))
describe('Dashboard widget pack', () => {
  it('bakes both compatibility URL fields without changing the template', () => {
    const url = 'https://widget.test/status'
    const built = makeWidgetManifest(template, url)
    expect(built.data.endpoint).toBe(url)
    expect(built.data.request.url).toBe(url)
    expect(built.data.interval).toBeGreaterThanOrEqual(60)
    expect(built.interval.seconds).toBe(built.data.interval)
    expect(template.data.endpoint).not.toBe(url)
  })

  it('rejects URLs that would package credentials or violate HTTPS', () => {
    for (const url of ['http://widget.test/status', 'https://a:b@widget.test/status', 'https://widget.test/status?token=abc', 'https://widget.invalid/status']) {
      expect(() => makeWidgetManifest(template, url)).toThrow()
    }
  })

  it('keeps both layouts in bounds with all binding sample values', () => {
    for (const [name, width] of [['card', 352], ['expanded', 576]]) {
      const view = layout[name]
      expect(view.containerTotalNum).toBe(view.textObject.length + view.imageObject.length)
      expect(view.textObject.length).toBeLessThanOrEqual(8)
      for (const block of view.textObject) {
        expect(block.xPosition + block.width).toBeLessThanOrEqual(width)
        expect(block.yPosition + block.height).toBeLessThanOrEqual(288)
        if (block.containerName === 'title') continue
        const binding = template.bindings[block.containerName].from.replace(/^data\./, '')
        const jsonKey = template.data.responseMap[binding].slice(2)
        expect(Buffer.byteLength(template.defaultData.response[jsonKey])).toBeLessThanOrEqual(32)
      }
    }
  })
})
