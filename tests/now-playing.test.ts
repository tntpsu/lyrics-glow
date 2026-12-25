import { describe, expect, it } from 'vitest'
import { trackKey } from '../src/now-playing'

describe('trackKey', () => {
  it('returns empty string when not playing', () => {
    expect(trackKey({ playing: false })).toBe('')
  })

  it('lowercases track + artist for stable comparison', () => {
    expect(trackKey({ playing: true, track: 'Bohemian Rhapsody', artist: 'Queen' }))
      .toBe('bohemian rhapsody|queen')
  })

  it('treats missing fields as empty for the key', () => {
    expect(trackKey({ playing: true, track: 'Foo' })).toBe('foo|')
  })

  it('produces different keys for different tracks', () => {
    const a = trackKey({ playing: true, track: 'Hey Jude', artist: 'Beatles' })
    const b = trackKey({ playing: true, track: 'Yesterday', artist: 'Beatles' })
    expect(a).not.toBe(b)
  })
})
