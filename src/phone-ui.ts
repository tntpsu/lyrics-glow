// Phone-settings copy and control rules. Kept free of DOM so unit tests
// can pin the empty-state messages and which controls stay usable.

export const EMPTY_PLAYBACK_HINT = 'Search or load a song first to start playback.'
export const EMPTY_LOAD_HINT = 'Enter artist and title, or tap a search result, then Load lyrics.'
export const EMPTY_SEARCH_HINT = 'Type at least 2 characters to search.'
export const EMPTY_SPOTIFY_CONNECT_HINT = 'Paste a Client ID first. Open the setup steps above if you still need one.'
export const EMPTY_SPOTIFY_DISCONNECT_HINT = 'Spotify is not connected yet.'
export const EMPTY_AUTODETECT_HINT = 'Connect Spotify first.'

export interface PlaybackControlState {
  playDisabled: boolean
  restartDisabled: boolean
  offsetDisabled: boolean
  hint: string
}

export function playbackControlState(songLoaded: boolean): PlaybackControlState {
  if (songLoaded) {
    return {
      playDisabled: false,
      restartDisabled: false,
      offsetDisabled: false,
      hint: '',
    }
  }
  return {
    playDisabled: true,
    restartDisabled: true,
    offsetDisabled: true,
    hint: EMPTY_PLAYBACK_HINT,
  }
}

/** Phone status line: empty-state copy until any load path (search, manual, Spotify) succeeds. */
export function playbackStatusHint(songLoaded: boolean, loadedStatus: string): string {
  return songLoaded ? loadedStatus : EMPTY_PLAYBACK_HINT
}

export function loadLyricsHint(artist: string, track: string): string | null {
  if (artist.trim() && track.trim()) return null
  return EMPTY_LOAD_HINT
}

export function searchQueryHint(query: string, minChars = 2): string | null {
  const q = query.trim()
  if (!q) return null
  if (q.length < minChars) return EMPTY_SEARCH_HINT
  return null
}

export function spotifyConnectHint(clientId: string): string | null {
  return clientId.trim() ? null : EMPTY_SPOTIFY_CONNECT_HINT
}

export function spotifyDisconnectHint(connected: boolean): string | null {
  return connected ? null : EMPTY_SPOTIFY_DISCONNECT_HINT
}

export function shouldExpandSpotifySetup(clientId: string, connected: boolean): boolean {
  return !connected && !clientId.trim()
}

export function spotifySetupSteps(redirectUri: string): string[] {
  return [
    'Go to developer.spotify.com/dashboard and click Create app (a free Spotify account works).',
    `Add this exact Redirect URI: ${redirectUri}`,
    'Select Web API if prompted, save, open Settings, and copy the Client ID into the field below.',
  ]
}
