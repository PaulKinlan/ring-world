# 2026-12-08: obs-unclean-exit (Antigravity, Gemini 4 Neon High)

Task: `obs-unclean-exit` (#111, `docs/tasks/obs-unclean-exit.md`, package `@arcward/obs`).
Branch: `antigravity/obs-unclean-exit-1`.

## Plan

- Implement `watchUncleanExit(hub, opts?)` in `packages/obs/src/unclean-exit/`:
  - Keeps a compact JSON marker in `localStorage` (`session`, `address`, `at`, optional `memory` figures), refreshed at most once per second and cleared on `pagehide` (and on `stop()`).
  - On startup, any marker left behind from a prior session becomes a single `obs.event('session.unclean-exit', ...)` record carrying those scrubbed fields before writing the new session's marker.
  - Respects privacy (`hub.ctx.address` is already scrubbed via `safeContext`; scrub defensive fields; guard `localStorage` access against SecurityError / QuotaExceededError).
- Add unit tests (`packages/obs/src/unclean-exit/watch.test.ts`) + real browser test (`packages/obs/src/unclean-exit/watch.browser.test.ts`) exercising an unclean crash/close (Playwright `page.crash` / closing without `pagehide`) vs normal reload/close, plus heartbeat cost measurement (< 0.05 ms/s budget).
