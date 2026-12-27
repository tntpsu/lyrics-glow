# TESTS — coverage matrix (lyrics-glow v0.4.5)

Last updated: 2026-12-26 (Spotify auto-detect idle copy on glasses and phone).

Full taxonomy + discipline: `~/.claude/skills/coverage-matrix/SKILL.md`. Empty cells block the next ship. `/ship-app` blocks if this file has unfilled cells.

## Use case × failure mode

| Use case | Happy | No track playing | LRCLIB miss | Spotify unreachable | Drift > 2s | Track change |
|---|---|---|---|---|---|---|
| Manual paste track → fetch lyrics | e2e (mock LRCLIB) | manual:hw | e2e | n/a | n/a | n/a |
| One-tap song search / autocomplete (`/api/search?q=`) | e2e + unit:lrclib | n/a | e2e (empty / 429 / timeout) | n/a | n/a | n/a |
| `/api/search` fallback when `/api/get` 404s | e2e + unit:lrclib | n/a | e2e | n/a | n/a | n/a |
| LRCLIB 429 / timeout messaging | e2e + unit:lrclib | n/a | n/a | n/a | n/a | n/a |
| Auto-detect Spotify currently-playing | e2e (mock Spotify) | e2e | e2e | manual:hw | e2e | e2e |
| Karaoke 3-line scroll + word-wrap (no mid-word cutoff) + title-first header | e2e + unit:glasses | n/a | n/a | n/a | n/a | e2e |
| End-of-song elapsed clamp | e2e + unit:lrc | n/a | n/a | n/a | n/a | n/a |
| Tap-pause-resume | e2e | n/a | n/a | n/a | n/a | n/a |
| Nothing-loaded phone controls (Play / Restart / Offset disabled + “Search or load a song first…”) | e2e + unit:phone-ui | e2e | n/a | n/a | n/a | n/a |
| Spotify auto-detect idle copy: glasses `Play a song on Spotify`, phone `Play a song on Spotify — lyrics will appear automatically.`; toggling auto-detect off restores the manual idle hint | e2e + unit:glasses + unit:phone-ui | e2e | n/a | n/a | n/a | n/a |
| Loaded phone empty-state hint hides after search, manual load, or Spotify auto-detect | e2e + unit:phone-ui | n/a | n/a | n/a | n/a | e2e |
| On-glasses hints: idle `Load a song on phone`, playing `Tap: Pause`, paused `Tap: Resume` | e2e + unit:glasses | e2e | n/a | n/a | n/a | n/a |
| Spotify Client ID setup steps + Redirect URI Copy | e2e + unit:phone-ui + unit:spotify-setup | n/a | n/a | n/a | n/a | n/a |
| Spotify PKCE callback reload rebuilds the glasses page, restores native storage, and finishes mocked token exchange | e2e + unit:even | n/a | n/a | e2e (mocked token endpoint) | n/a | n/a |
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
- **Unit:** 117/117 tests passing (LRC parser + binary-search line picker + offset clock + end-of-song clamp + auto-detect helpers + LRCLIB search/429/timeout + song-search query/filter/stale-request/direct-load + Spotify timeout + menu + SDK floor + legacy storage cleanup + glasses hints/word-wrap/title-first header + Spotify idle copy + empty-state phone copy + Redirect URI clipboard helper + Even runtime first-launch / OAuth-reload rebuild / dual-failure)
- **E2E:** `npm run test:e2e` boots a local mock LRCLIB/Spotify server, Vite, and the simulator, then runs smoke + karaoke + plain + not-found + HTTP error + search fallback + 429 + timeout + one-tap song search + empty/429/timeout search + Spotify setup guide + Spotify OAuth reload + Spotify idle toggle + Spotify auto-detect (109/109). The double-tap exit runs last in the smoke scenario: simulator 0.9.5 honours `shutDownPageContainer`, so every input after it is dropped.
- **Backend integration:** `scripts/test-backends.mjs` — LRCLIB live fetch
- **Performance:** 250ms re-render cadence (faster than dashboard's 10s heartbeat) — verified by hand
- **Security:** Spotify PKCE tokens in Even Hub storage; no secrets in source ✓
- **Privacy:** no song history persisted server-side; lookups go to LRCLIB, optional auto-detect goes to Spotify
- **Migration:** leftover `lyricsglow:bridge-url:v1` keys are cleared on boot and ignored
- **Regression:** drift-correction (re-anchor when our clock and Spotify diverge >2s), track-change detection, failed-lookup cooldown

## Outstanding gaps

- [ ] Live Spotify OAuth flow on a real phone (e2e covers a mocked `?code=` WebView reload; hardware PKCE is still manual)
- [ ] Musixmatch fallback when LRCLIB misses
- [ ] Phone-side MediaSession auto-detect (no Spotify developer app)
