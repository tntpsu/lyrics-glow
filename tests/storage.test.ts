// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import { clearLegacyBridgeUrl, getLastSong, setLastSong } from '../src/storage'

afterEach(() => {
  window.localStorage.clear()
})

describe('clearLegacyBridgeUrl', () => {
  it('clears a leftover bridge URL without touching last-song memory', async () => {
    window.localStorage.setItem('lyricsglow:bridge-url:v1', 'http://10.168.168.105:8790')
    await setLastSong('Queen', 'Bohemian Rhapsody')
    await clearLegacyBridgeUrl()
    expect(window.localStorage.getItem('lyricsglow:bridge-url:v1')).toBe('')
    await expect(getLastSong()).resolves.toEqual({ artist: 'Queen', track: 'Bohemian Rhapsody' })
  })

  it('does not throw when the leftover key is missing', async () => {
    await expect(clearLegacyBridgeUrl()).resolves.toBeUndefined()
  })
})
