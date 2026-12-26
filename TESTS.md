# TESTS — coverage matrix (lyrics-glow v0.4.2)

Last updated: 2026-12-26 (live LRCLIB simulator system tests).

## Three layers

| Layer | Command | Network | When it runs | What it proves |
|---|---|---|---|---|
| Mocked CI e2e | `npm run test:e2e` | Local mock LRCLIB + Spotify (`scripts/mock-backends.mjs`) | Every PR (`/.github/workflows/test.yml`) | Deterministic boot, search, karaoke, errors, menu, and auto-detect. No third-party uptime. |
| Live-LRCLIB system | `npm run test:live` | Real `https://lrclib.net` only — zero LRCLIB HTTP mocks | Locally, and on demand via `.github/workflows/live-system-test.yml` (`workflow_dispatch`) | The built app inside `evenhub-simulator` types into Search song, taps a real Synced result, loads Queen / Bohemian Rhapsody, and shows a real not-found. |
| Physical device | Manual | Real LRCLIB + Spotify OAuth inside Even Hub WebView, plus BLE | Before a glasses ship | WKWebView CORS/ATS, Spotify PKCE, and hardware gestures the desktop simulator cannot reproduce. |

`npm run test:live` builds `dist/`, serves it with `vite preview`, and drives the simulator phone window (xdotool + OCR) plus glasses gestures. It needs a display (`xvfb-run` if headless), `xdotool`, `tesseract-ocr`, and ImageMagick. It refuses `LRCLIB_BASE` / `MOCK_BASE`.

Full taxonomy + discipline: `~/.claude/skills/coverage-matrix/SKILL.md`. Empty cells block the next ship. `/ship-app` blocks if this file has unfilled cells.

## Use case × failure mode

| Use case | Happy | No track playing | LRCLIB miss | Spotify unreachable | Drift > 2s | Track change |
|---|---|---|---|---|---|---|
| Manual paste track → fetch lyrics | e2e (mock LRCLIB) + live:manual-load | manual:hw | e2e + live:not-found | n/a | n/a | n/a |
| One-tap song search / autocomplete (`/api/search?q=`) | e2e + live:search-karaoke + unit:lrclib | n/a | e2e (empty / 429 / timeout) + live:not-found | n/a | n/a | n/a |
| `/api/search` fallback when `/api/get` 404s | e2e + unit:lrclib | n/a | e2e | n/a | n/a | n/a |
| LRCLIB 429 / timeout messaging | e2e + unit:lrclib | n/a | n/a | n/a | n/a | n/a |
| Auto-detect Spotify currently-playing | e2e (mock Spotify) | e2e | e2e | manual:hw | e2e | e2e |
| Karaoke 3-line scroll | e2e | n/a | n/a | n/a | n/a | e2e |
| End-of-song elapsed clamp | e2e + unit:lrc | n/a | n/a | n/a | n/a | n/a |
| Tap-pause-resume | e2e | n/a | n/a | n/a | n/a | n/a |
| Swipe-bias offset | e2e | n/a | n/a | n/a | n/a | n/a |
| v0.4.0 contextual menu: Lyrics earlier / later move the persisted offset by 500 ms (state marker `offset=`), Restart with no song is a no-op; spec passes the SDK page-menu validator; `stepOffset` clamps to the slider range | e2e + unit:menu + unit:lrc (`lyricClockMs`) | unit:menu (limits, unique ids, no exit item, clamp) | n/a | n/a | n/a | n/a |
| Menu Restart song / Center on clock with a loaded song; Re-sync to player with auto-detect on | e2e | e2e:7 (no song) | n/a | manual:hw | e2e | e2e |
| SDK floor: pin ≥ 0.0.16, installed = pin, `app.json` `min_sdk_version` = installed (0.0.14 / 0.0.15 re-fire timers, see KNOWN_QUIRKS) | unit:sdk-floor | unit:sdk-floor | n/a | n/a | n/a | n/a |
| Position-anchored clock | unit:lrc | unit:lrc | n/a | n/a | n/a | n/a |
| Drift correction (re-anchor on >2s) | e2e + unit:lrc | n/a | n/a | manual:hw | e2e | e2e |
| LRC parser (multi-stamp, dedupe) | unit:lrc | unit:lrc:rejects | n/a | n/a | n/a | n/a |
| LRCLIB HTTP client | unit:lrclib | n/a | unit:lrclib | n/a | n/a | n/a |
| Last-song memory | unit:storage | n/a | n/a | n/a | n/a | n/a |
| Legacy bridge-url storage key is cleared and ignored | unit:storage | n/a | n/a | n/a | n/a | n/a |
| Spotify poll cadence 3s | e2e | e2e | n/a | manual:hw | e2e | e2e |

## By dimension (status)

- **Static:** lint+tsc ✓, app-json validation ✓ (public HTTPS origins only; zero stale-IP warnings)
- **Unit:** 83/83 tests passing (LRC parser + binary-search line picker + offset clock + end-of-song clamp + auto-detect helpers + LRCLIB search/429/timeout + song-search query/filter/stale-request/direct-load + Spotify timeout + menu + SDK floor + legacy storage cleanup)
- **E2E:** `npm run test:e2e` boots a local mock LRCLIB/Spotify server, Vite, and the simulator, then runs smoke + karaoke + plain + not-found + HTTP error + search fallback + 429 + timeout + one-tap song search + empty/429/timeout search + Spotify auto-detect (70/70). The double-tap exit runs last in the smoke scenario: simulator 0.9.5 honours `shutDownPageContainer`, so every input after it is dropped.
- **Live system:** `npm run test:live` serves the built app in `evenhub-simulator` against real `https://lrclib.net` (search-karaoke, manual Queen / Bohemian Rhapsody, nonsense not-found). Not part of PR CI. Live run notes: LRCLIB CORS is `Access-Control-Allow-Origin: *`; `/api/get` 404 is logged by the simulator as `[fetch] 404` and the phone still shows the friendly not-found message; a free-text search for `bohemian rhapsody` currently ranks a Synced record whose artist and title are both `Bohemian Rhapsody - Queen`, and the suite taps that top Synced row.
- **Backend integration:** `scripts/test-backends.mjs` — Node-only LRCLIB live fetch (no simulator, no phone UI)
- **Performance:** 250ms re-render cadence (faster than dashboard's 10s heartbeat) — verified by hand
- **Security:** Spotify PKCE tokens in Even Hub storage; no secrets in source ✓
- **Privacy:** no song history persisted server-side; lookups go to LRCLIB, optional auto-detect goes to Spotify
- **Migration:** leftover `lyricsglow:bridge-url:v1` keys are cleared on boot and ignored
- **Regression:** drift-correction (re-anchor when our clock and Spotify diverge >2s), track-change detection, failed-lookup cooldown

## Outstanding gaps

- [ ] Live Spotify OAuth flow on a real phone (e2e uses injected mock tokens)
- [ ] Musixmatch fallback when LRCLIB misses
- [ ] Phone-side MediaSession auto-detect (no Spotify developer app)
