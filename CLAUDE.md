# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

**Lyrics Glow** — synced lyrics overlay for Even Realities G2 smart glasses. Manual mode is the zero-setup default: search for a song or paste artist + title, fetch synced LRC lyrics from [LRCLIB](https://lrclib.net/), and render a karaoke-style line-by-line follow on the glasses display. Optional Spotify auto-detect (PKCE) follows the currently playing track on any device.

One of four Even-glasses-app repos at `~/Documents/{Cue,Pulse,Glance,lyrics-glow}`.

## Commands

```bash
npm run dev                   # Vite (port set in vite.config.ts)
npm run build                 # tsc + vite build → dist/
npm run pack                  # lint-app-json + evenhub pack → lyrics-glow.ehpk
npm run deploy                # build + pack
npm test                      # vitest (117 tests)
npm run sim                   # simulator on :9898 (launched by path; npx evenhub-simulator 404s)
npm run test:e2e              # mock-backed simulator regression (109 checks)
npx evenhub upload lyrics-glow.ehpk -m "<changelog>"   # CLI 0.2.0; one-time `evenhub login` from a real Terminal
npm run test:backends         # live integration tests against LRCLIB
npx evenhub qr --url http://<lan-ip>:<port>
```

## Architecture

1. **Manual mode**: phone settings search LRCLIB (`/api/search?q=`) or take artist + title, `src/lrclib.ts` looks up lyrics, and a local clock drives the karaoke window. Search taps load the lyrics already in the search payload.
2. **Auto-detect** (optional): polls Spotify currently-playing every 3s after PKCE sign-in. On track change the app fetches LRCLIB lyrics (passing album/duration when Spotify reports them) and anchors the clock to the reported position.
3. **LRC lookup** (`src/lrclib.ts`): hits `https://lrclib.net/api/get?artist_name=…&track_name=…`. On 404, falls back to `/api/search` and prefers a synced match. Public, no auth, free.
4. **LRC parser** (`src/lrc.ts`): parses `[mm:ss.cc]` timestamps, builds an array of `{ts, line}`. Binary search by current playback position picks the line to display. Elapsed time clamps at track duration, or at the last lyric timestamp when duration is unknown.
5. **Glasses render** (`src/main.ts` + `src/even.ts`): full-screen text container; updates ~250ms ticked from playback position. Single full-screen container (the same pattern as Cue / Pulse).

## Conventions

- **Manual mode** is the default. The user searches for a song or pastes artist + title, fetches LRC, then taps Play — Lyrics Glow runs its own playback timer (no real audio sync, just a constant-rate clock).
- **Auto-detect requires Spotify PKCE**. Without a connected Spotify session the checkbox stays off. There is no local Mac bridge in the public build.
- **No-LRC fallback**: if LRCLIB has no synced version, the glasses show the first six plain (un-synced) lines as a static block. No auto-scroll.
- **State markers**: `console.log('[lyricsglow:state] ...')` from `src/main.ts paint()` — used by `scripts/regression.mjs` and the shared `countStateLogs()` helper. The marker now carries `hint=load|pause|resume`. Phone empty-state and Spotify setup emit `[lyricsglow:ui]` / `[lyricsglow:ui-action]` / `[lyricsglow:spotify-copy]`.
- **Empty state**: Play / Restart / Offset stay disabled until lyrics load. With auto-detect off, the phone hint is `Search or load a song first to start playback.` and glasses idle text is `Load a song on phone`. With auto-detect on and Spotify connected, glasses say `Play a song on Spotify` / `Lyrics will appear automatically` and the phone hint is `Play a song on Spotify — lyrics will appear automatically.`
- **Glasses hints**: playing `Tap: Pause · Hold: Sync`, paused `Tap: Resume · Hold: Sync`. Karaoke lines word-wrap to the 576×288 panel (padding 6, ~564 px inner width) with no mid-word cutoffs. Header is title-first (`Track — Primary Artist`) on one line.
- **Network whitelist**: `app.json` allows only `https://lrclib.net`, `https://accounts.spotify.com`, and `https://api.spotify.com`.

## Critical quirks (also see KNOWN_QUIRKS.md)

- **LRCLIB occasionally returns synced lyrics with malformed timestamps** (`[mm:ss]` without subseconds). Parser must handle both `[mm:ss]` and `[mm:ss.cc]`.
- **Spotify auto-detect polling is 3s** — fast enough to catch track changes without hammering the Web API. Failed LRCLIB lookups retry after 8s, not on every poll.
- **Concurrent `textContainerUpgrade` crashes the BLE link** — render serialized in `src/even.ts`. Same pattern as Cue / Pulse.
- **SDK is 0.0.16, pinned exactly; `tests/sdk-floor.test.ts` refuses anything lower.** The contextual menu (`src/menu.ts`) is attached once at page creation in `src/even.ts`; the offset items edit the same `offsetMs` the phone slider does and persist it. The `[lyricsglow:state]` marker carries `offset=` so the simulator run can assert menu actions with no song loaded.
- **Spotify PKCE reloads the Even Hub WebView in the same session.** `createStartUpPageContainer` then returns non-zero; `connectEvenRuntime` falls back to `rebuildPageContainer` (`Promise<boolean>` on SDK 0.0.16) so native storage and glasses paints survive the OAuth callback.

## Roadmap (v0.3+)

- Phone-side music auto-detect via MediaSession API (no Spotify developer app) — see `~/Documents/Pulse/ROADMAP.md` § "Lyrics Glow"
- Translation overlay for non-English lyrics
- Singing-practice scoring (mic-on, pitch/timing)

## Sister repos

`Cue / Pulse / Glance` share `KNOWN_QUIRKS.md`, `NOTICE`, `scripts/lint-app-json.mjs`. The four apps have divergent state machines; don't propagate `src/` files cross-repo.
