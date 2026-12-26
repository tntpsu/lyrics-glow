// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { copyTextToClipboard } from '../src/spotify-setup'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('copyTextToClipboard', () => {
  it('writes through the Clipboard API when it is available', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await expect(copyTextToClipboard('https://lyrics.example/')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith('https://lyrics.example/')
  })

  it('falls back to execCommand when the Clipboard API is missing', async () => {
    vi.stubGlobal('navigator', {})
    document.execCommand = vi.fn().mockReturnValue(true)
    await expect(copyTextToClipboard('https://lyrics.example/')).resolves.toBe(true)
    expect(document.execCommand).toHaveBeenCalledWith('copy')
  })

  it('rejects an empty value', async () => {
    await expect(copyTextToClipboard('   ')).resolves.toBe(false)
  })
})
