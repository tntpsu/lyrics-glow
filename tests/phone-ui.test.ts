import { describe, expect, it } from 'vitest'
import {
  EMPTY_LOAD_HINT,
  EMPTY_PLAYBACK_HINT,
  EMPTY_PLAYBACK_HINT_CONNECT,
  EMPTY_PLAYBACK_HINT_SPOTIFY,
  EMPTY_SEARCH_HINT,
  EMPTY_SPOTIFY_CONNECT_HINT,
  EMPTY_SPOTIFY_DISCONNECT_HINT,
  emptyPlaybackHint,
  isEmptyPlaybackHint,
  loadLyricsHint,
  playbackControlState,
  playbackStatusHint,
  searchQueryHint,
  shouldExpandSpotifySetup,
  spotifyConnectHint,
  spotifyDisconnectHint,
  spotifySetupSteps,
} from '../src/phone-ui'

describe('playbackControlState', () => {
  it('disables play, restart, and offset until a song is loaded', () => {
    expect(playbackControlState(false)).toEqual({
      playDisabled: true,
      restartDisabled: true,
      offsetDisabled: true,
      hint: EMPTY_PLAYBACK_HINT,
    })
  })

  it('enables playback controls after lyrics load', () => {
    expect(playbackControlState(true)).toEqual({
      playDisabled: false,
      restartDisabled: false,
      offsetDisabled: false,
      hint: '',
    })
  })

  it('asks the user to play Spotify when auto-detect is on and connected', () => {
    expect(playbackControlState(false, { autoDetect: true, spotifyConnected: true })).toEqual({
      playDisabled: true,
      restartDisabled: true,
      offsetDisabled: true,
      hint: EMPTY_PLAYBACK_HINT_SPOTIFY,
    })
    expect(emptyPlaybackHint({ autoDetect: true, spotifyConnected: true })).toBe(EMPTY_PLAYBACK_HINT_SPOTIFY)
  })

  it('asks the user to connect Spotify when auto-detect is on but disconnected', () => {
    expect(playbackControlState(false, { autoDetect: true, spotifyConnected: false }).hint).toBe(
      EMPTY_PLAYBACK_HINT_CONNECT,
    )
  })

  it('hides the empty-state hint after lyrics load even if auto-detect stays on', () => {
    expect(playbackControlState(true, { autoDetect: true, spotifyConnected: true })).toEqual({
      playDisabled: false,
      restartDisabled: false,
      offsetDisabled: false,
      hint: '',
    })
  })

  it('hides the empty-state status after search, manual, or Spotify auto-detect load', () => {
    expect(playbackStatusHint(false, 'Glasses connected.')).toBe(EMPTY_PLAYBACK_HINT)
    expect(playbackStatusHint(false, 'Glasses connected.', { autoDetect: true, spotifyConnected: true })).toBe(
      EMPTY_PLAYBACK_HINT_SPOTIFY,
    )
    expect(playbackStatusHint(false, 'Glasses connected.', { autoDetect: true, spotifyConnected: false })).toBe(
      EMPTY_PLAYBACK_HINT_CONNECT,
    )
    expect(playbackStatusHint(true, 'Loaded 12 time-synced lines. Tap glasses (or Play) to start.')).toBe(
      'Loaded 12 time-synced lines. Tap glasses (or Play) to start.',
    )
    expect(playbackStatusHint(true, 'Auto-loaded: White Christmas — Bing Crosby')).toBe(
      'Auto-loaded: White Christmas — Bing Crosby',
    )
    expect(playbackStatusHint(true, 'Auto-loaded: White Christmas — Bing Crosby')).not.toBe(EMPTY_PLAYBACK_HINT)
    expect(isEmptyPlaybackHint(EMPTY_PLAYBACK_HINT)).toBe(true)
    expect(isEmptyPlaybackHint(EMPTY_PLAYBACK_HINT_SPOTIFY)).toBe(true)
    expect(isEmptyPlaybackHint('Glasses connected.')).toBe(false)
  })
})

describe('empty-state hints', () => {
  it('asks for artist and title before a manual load', () => {
    expect(loadLyricsHint('', 'Song')).toBe(EMPTY_LOAD_HINT)
    expect(loadLyricsHint('Queen', 'Bohemian Rhapsody')).toBeNull()
  })

  it('asks for a longer query when search is too short', () => {
    expect(searchQueryHint('a')).toBe(EMPTY_SEARCH_HINT)
    expect(searchQueryHint('queen')).toBeNull()
    expect(searchQueryHint('')).toBeNull()
  })

  it('explains Spotify connect and disconnect no-ops', () => {
    expect(spotifyConnectHint('')).toBe(EMPTY_SPOTIFY_CONNECT_HINT)
    expect(spotifyConnectHint('abc')).toBeNull()
    expect(spotifyDisconnectHint(false)).toBe(EMPTY_SPOTIFY_DISCONNECT_HINT)
    expect(spotifyDisconnectHint(true)).toBeNull()
  })
})

describe('Spotify setup guide', () => {
  it('stays expanded until a Client ID is saved or Spotify is connected', () => {
    expect(shouldExpandSpotifySetup('', false)).toBe(true)
    expect(shouldExpandSpotifySetup('client-id', false)).toBe(false)
    expect(shouldExpandSpotifySetup('', true)).toBe(false)
  })

  it('includes the three setup steps and the exact redirect URI', () => {
    const steps = spotifySetupSteps('https://example.test/app')
    expect(steps).toHaveLength(3)
    expect(steps[0]).toMatch(/developer\.spotify\.com\/dashboard/)
    expect(steps[0]).toMatch(/Create app/)
    expect(steps[1]).toContain('https://example.test/app')
    expect(steps[2]).toMatch(/Client ID/)
  })
})
