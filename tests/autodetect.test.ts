import { describe, expect, it } from 'vitest'
import {
  LOOKUP_RETRY_MS,
  canEnableAutoDetect,
  createPollGuard,
  shouldAttemptLookup,
} from '../src/autodetect'

describe('canEnableAutoDetect', () => {
  it('allows Spotify-only auto-detect with no bridge URL', () => {
    expect(canEnableAutoDetect(true, '')).toBe(true)
    expect(canEnableAutoDetect(true, '   ')).toBe(true)
  })

  it('allows a bridge URL with no Spotify session', () => {
    expect(canEnableAutoDetect(false, 'http://127.0.0.1:8791')).toBe(true)
  })

  it('rejects enable when neither Spotify nor a bridge is configured', () => {
    expect(canEnableAutoDetect(false, '')).toBe(false)
    expect(canEnableAutoDetect(false, '   ')).toBe(false)
  })
})

describe('shouldAttemptLookup', () => {
  it('attempts a new track that has not loaded', () => {
    expect(shouldAttemptLookup('b|b', 'a|a', '', 0, 1_000)).toBe(true)
  })

  it('skips a track that already loaded', () => {
    expect(shouldAttemptLookup('a|a', 'a|a', '', 0, 1_000)).toBe(false)
  })

  it('does not retry a failed lookup inside the cooldown window', () => {
    expect(shouldAttemptLookup('b|b', '', 'b|b', 1_000, 1_000 + LOOKUP_RETRY_MS - 1)).toBe(false)
  })

  it('retries a failed lookup after the cooldown window', () => {
    expect(shouldAttemptLookup('b|b', '', 'b|b', 1_000, 1_000 + LOOKUP_RETRY_MS)).toBe(true)
  })

  it('attempts a different track immediately after another track failed', () => {
    expect(shouldAttemptLookup('c|c', '', 'b|b', 1_000, 1_500)).toBe(true)
  })
})

describe('createPollGuard', () => {
  it('rejects a second begin while a poll is in flight', () => {
    const g = createPollGuard()
    const first = g.tryBegin()
    expect(first).toBe(1)
    expect(g.tryBegin()).toBeNull()
    g.end(first!)
    expect(g.tryBegin()).toBe(2)
  })

  it('marks an in-flight poll stale after invalidate', () => {
    const g = createPollGuard()
    const first = g.tryBegin()!
    g.invalidate()
    expect(g.isCurrent(first)).toBe(false)
    const next = g.tryBegin()
    expect(next).not.toBeNull()
    expect(g.isCurrent(next!)).toBe(true)
    g.end(first)
    expect(g.tryBegin()).toBeNull()
  })
})
