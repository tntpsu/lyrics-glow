# Lyrics Glow

> **Karaoke through your glasses.**

A standalone Even Realities G2 plugin that scrolls time-synced lyrics on the 576×288 greyscale display. Three-line karaoke window (prev / **▶ current** / next / next+1), manual play/pause via tap, swipe to nudge ±1 line if the sync drifts.

Manual mode is the zero-setup default: search for a song or type artist + title, load lyrics from [LRCLIB](https://lrclib.net/), and start the local karaoke clock. Optional Spotify auto-detect follows the currently playing track after a one-time PKCE sign-in.

## Status: v0.4.2 (one-tap song search)

> **v0.4.2:** Phone settings add a **Search song** box with debounced LRCLIB `/api/search?q=` autocomplete. Tap a result to fill artist/title and load the lyrics already returned by search — no extra `/api/get` round-trip. Artist + Title + Load lyrics still work for exact manual entry.

> **v0.4.0 (2026-11-03):** SDK 0.0.10 → **0.0.16**, simulator 0.9.5, CLI 0.2.0; install floor is now Even app 2.2.10. Tap-and-hold opens a five-item contextual menu: Restart song, Lyrics earlier 500ms, Lyrics later 500ms (both move the same offset the phone slider edits and persist it), Center on clock (clears the swipe bias without a ring), Re-sync to player (forces the next auto-detect poll to reload and re-anchor). The state marker now carries `offset=` so the simulator run can assert the offset items without a song. `tests/sdk-floor.test.ts` refuses a pin below 0.0.16.

The public build is bridge-free. `app.json` whitelists only `https://lrclib.net`, `https://accounts.spotify.com`, and `https://api.spotify.com`.

## How it works (manual mode)

1. Open Lyrics Glow from the Even Hub launcher on your phone.
2. Type at least two characters into **Search song** (or press Enter). Matching LRCLIB tracks appear with duration and a Synced / Plain badge; tap one to load it. You can still type **Artist** + **Title** exactly (e.g. `Queen` / `Bohemian Rhapsody`) and hit **Load lyrics**.
3. Load calls [LRCLIB](https://lrclib.net) — community-maintained, no account needed — and parses the `[mm:ss.xx]`-stamped LRC into a sorted line table. Search loads the lyrics already returned by `/api/search`. Exact lookup uses `/api/get`, and if that misses it falls back to `/api/search` and prefers a synced match. Until a song is loaded, Play / Restart / Offset stay disabled and the phone says **Search or load a song first to start playback.**
4. Put on the glasses. The idle screen says **Load a song on phone**. With Spotify auto-detect on, it instead says **Play a song on Spotify** / **Lyrics will appear automatically**.
5. **Tap** glasses to start playback. The 3-line karaoke window advances against a local clock that's anchored to your tap. While playing the glasses show `Tap: Pause · Hold: Sync`; while paused they show `Tap: Resume · Hold: Sync`.
6. If lyrics drift (BLE + WebView render adds latency), drag the **Offset** slider in phone settings — negative shows lyrics earlier, positive later. The setting persists.
7. **Swipe up / down** on the glasses to nudge ±1 line manually if a verse goes out of sync.
8. **Tap again** to pause/resume.
9. **Glasses double-tap** = exit. **Ring double-tap** = clear manual line bias and re-anchor to the picker.
10. **Tap-and-hold** opens the contextual menu.

At the end of the track, elapsed time stops at the known duration, or at the last lyric timestamp when duration is unknown.

## How auto-detect works (optional Spotify)

1. Open **Spotify Client ID setup** on the phone page. Go to [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), click **Create app**, paste the Redirect URI shown in the app (use **Copy**), select **Web API** if prompted, then copy the Client ID from Settings.
2. Paste the Client ID, tap **Connect Spotify**, and approve the PKCE sign-in. The setup steps collapse after a Client ID is saved or Spotify is connected.
3. Tick **Use auto-detect**. Until a track is playing, the glasses say **Play a song on Spotify** and the phone says **Play a song on Spotify — lyrics will appear automatically.**
4. Play a song on any device logged into that Spotify account.
5. Within 3s the app fetches the matching LRCLIB lyrics (passing album and duration when Spotify reports them), anchors the karaoke clock to the current playback position, and the glasses start scrolling in sync.
6. Pause Spotify → karaoke pauses. Skip to next track → fresh lyrics auto-load. Drift > 2s → auto re-anchor.

Manual song picker still works as before. Turning auto-detect off leaves the manual flow untouched.

## Glasses gestures

| Gesture | Action |
|---|---|
| Single tap | Toggle play / pause |
| Swipe up | Nudge current line backward (-1) |
| Swipe down | Nudge current line forward (+1) |
| Ring double-tap | Clear manual bias; resync to clock |
| Glasses double-tap | Exit app |
| Tap-and-hold | Contextual menu: Restart song, Lyrics earlier / later 500ms, Center on clock, Re-sync to player |

## When LRCLIB has no time-sync

Some tracks only have **plain** (untimed) lyrics in LRCLIB — particularly newer or obscure releases. Lyrics Glow detects this and falls back to showing the first six plain-text lines as a static block. No auto-scroll.

## Development

```bash
npm install
npm run dev          # Vite dev server on :5177 (host 0.0.0.0 for LAN)
npm run build        # tsc + vite build → dist/
npm run pack         # evenhub pack → lyrics-glow.ehpk
npm run deploy       # build + pack
npm test             # Vitest unit tests (109 passing)
npm run test:watch   # Vitest watch mode
npm run sim          # simulator on :9898 against the dev server
npm run test:e2e     # Mock-backed simulator suite (97 passing; starts mock + Vite + sim)
npx evenhub upload lyrics-glow.ehpk -m "<changelog>"   # CLI 0.2.0, after a one-time evenhub login from a real Terminal
```

Test on real glasses via QR:
```bash
npx evenhub qr --url http://<your-mac-lan-ip>:5177
```

Test in simulator (the package is scoped and ships no `.bin`, so `npx evenhub-simulator` 404s; `npm run sim` launches it by path):
```bash
npm run dev & npm run sim
```

## Source files

| File | Purpose |
|---|---|
| `src/main.ts` | Entry, phone settings UI, state machine, 250ms render tick |
| `src/glasses.ts` | 576×288 glasses layout, karaoke word-wrap, title-first header, and Tap/Hold control hints |
| `src/phone-ui.ts` | Empty-state copy and which phone controls stay usable |
| `src/spotify-setup.ts` | Redirect URI clipboard helper with WebView fallback |
| `src/even.ts` | Glasses runtime wrapper (text container, gestures, contextual menu, BLE-write mutex) |
| `src/menu.ts` | Contextual-menu spec (ids + verb labels) and the offset step/clamp |
| `src/lrc.ts` | Pure-logic LRC parser + binary-search line picker + window helper + end-of-song clamp |
| `src/lrclib.ts` | LRCLIB HTTP client (`/api/get`, `/api/search` fallback, and free-text song search) |
| `src/spotify.ts` | Spotify PKCE OAuth + currently-playing client |
| `src/storage.ts` | Native `setLocalStorage` wrapper for last song + offset memory |
| `tests/lrc.test.ts` | Parser edge cases, line-picker correctness, offset clock, end-of-song clamp |
| `tests/lrclib.test.ts` | Fetch-mocked request shape, search fallback, song-search filtering, 429/timeout mapping |
| `scripts/regression.mjs` | Simulator scenarios (smoke, karaoke, plain/error lyrics, search fallback, one-tap song search, 429/timeout, Spotify setup, Spotify auto-detect) |
| `scripts/mock-backends.mjs` | Local LRCLIB + Spotify mock used by `npm run test:e2e` |
| `scripts/run-e2e.mjs` | Boots mock, Vite, and the simulator, then runs every e2e scenario |

## Privacy

- No mic, no camera, no audio capture.
- Manual lookup and song search send the query you type to [LRCLIB](https://lrclib.net) to find the matching record.
- Optional Spotify auto-detect talks to `accounts.spotify.com` for PKCE sign-in and `api.spotify.com` for the currently playing track. Tokens stay in Even Hub native storage on the phone.
- The last song you loaded is stored locally on your phone. Nothing is sent to anyone other than LRCLIB, and Spotify when you connect it.
- No analytics, no telemetry.

## Packaging

`app.json` whitelists `https://lrclib.net`, `https://accounts.spotify.com`, and `https://api.spotify.com` — no edits needed before `npm run pack`.

## Roadmap

Full plan in `~/Documents/Pulse/ROADMAP.md` § "Plan: Lyrics Overlay".
