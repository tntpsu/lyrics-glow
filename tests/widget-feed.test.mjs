import { expect, it, vi } from 'vitest'
import { formatNowPlaying, unavailable } from '../scripts/widget-feed.mjs'

const track = {
  playing: true, artist: 'Test Artist', track: 'Test Track',
  positionMs: 2100, fetchedAt: new Date().toISOString(),
}
it('selects a lyric at the captured playback position and caches lyrics per song', async () => {
  const fake = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    syncedLyrics: '[00:01.00]first\n[00:02.00]second\n[00:03.00]third',
  })))
  expect(await formatNowPlaying(track, fake)).toMatchObject({ overview: 'Test Track\nTest Artist', details: 'second' })
  expect((await formatNowPlaying({ ...track, positionMs: 3200 }, fake)).details).toBe('third')
  expect(fake).toHaveBeenCalledTimes(1)
})
it('preserves the track when lyrics fail and handles paused/stale snapshots', async () => {
  const fake = vi.fn().mockRejectedValue(new Error('connection error'))
  expect(await formatNowPlaying({ ...track, track: 'Different Track' }, fake)).toMatchObject({
    overview: 'Different Track\nTest Artist', details: 'Lyrics lookup unavailable',
  })
  expect((await formatNowPlaying({ status: 'ok', playing: false }, fake)).overview).toBe('Nothing playing')
  expect(await formatNowPlaying({ ...track, fetchedAt: '2000-01-01' }, fake)).toEqual(unavailable)
  expect(fake).toHaveBeenCalledTimes(1)
})
