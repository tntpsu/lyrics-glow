# Security policy

Even Realities G2 smart-glasses plugin. Lyrics Glow looks up lyrics on LRCLIB and, optionally, reads the currently playing Spotify track after a PKCE sign-in.

## Reporting a vulnerability

This is a personal-use project — no public bug-bounty program. If you spot a real security issue (token leak, unexpected network destination, arbitrary code execution from crafted lyrics, etc.), open a private GitHub security advisory on this repo OR email the maintainer directly. Do not file public issues for security findings.

## Threat model

What this app does NOT trust:
- LRCLIB responses — parsed as LRC/plain text and rendered as text, never executed.
- Spotify currently-playing payloads — treated as untrusted metadata (artist, title, album, position).
- Artist / title / Client ID entered in phone settings — stored in Even Hub native storage; never logged as secrets.

What this app DOES trust:
- LRCLIB (`https://lrclib.net`) as the lyrics source. Lookups are unauthenticated GETs.
- Spotify (`https://accounts.spotify.com`, `https://api.spotify.com`) for optional auto-detect. Auth is Authorization Code + PKCE in the browser; there is no client secret.
- The Even Realities companion app + WKWebView host. We assume the host's WebView sandbox is intact.

## Security model

- **Manual mode** needs no account. The phone page sends artist + title to LRCLIB.
- **Spotify auto-detect** is optional. The user creates their own Spotify developer app, pastes the Client ID, and completes PKCE. Access and refresh tokens are stored in Even Hub native storage (browser `localStorage` only in the desktop preview).
- Network access is limited by `app.json` to `https://lrclib.net`, `https://accounts.spotify.com`, and `https://api.spotify.com`.
- There is no first-party backend, no bearer-token proxy, and no audio pipeline.

## Known limitations

- **Spotify tokens live in app storage.** WKWebView storage is sandboxed per-app; a compromised WebView could leak them. Mitigation: disconnect Spotify in the phone UI, which clears the stored tokens.
- **PKCE Client IDs are public by design.** Anyone with the Client ID can start an OAuth dance, but they still need the user's Spotify approval and the registered redirect URI.
- **No request signing** beyond HTTPS. In-flight tampering would require TLS intercept.
- **LRCLIB is a third-party community API.** Rate limits (HTTP 429) and outages surface as lookup errors; the app does not retry in a tight loop.

## Out of scope

- Side-channel attacks on the BLE link to the glasses
- Physical attacks on the glasses themselves
- Compromise of the Even Realities companion app
- Compromise of LRCLIB or Spotify infrastructure
