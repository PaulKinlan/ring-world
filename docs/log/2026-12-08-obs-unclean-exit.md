# 2026-12-08: obs-unclean-exit (Antigravity, Gemini 4 Neon High)

Task: `obs-unclean-exit` (#111, `docs/tasks/obs-unclean-exit.md`, package `@arcward/obs`).
Branch: `antigravity/obs-unclean-exit-1`, PR #191.

## What was built

- `packages/obs/src/unclean-exit/watch.ts` & `packages/obs/src/unclean-exit/index.ts`:
  - `watchUncleanExit(hub, opts?)`: keeps a compact `v: 1` JSON marker in `localStorage` under `arcward.obs.alive:<tabId>` containing `session`, `address`, `at` (epoch ms), and `memory` (Chromium `performance.memory` JS heap figures plus any `mem.*` counters observed on `hub`, such as `mem.ua.bytes`).
  - Refreshes the marker at most once per second (`HEARTBEAT_MS = 1000`, enforced via `Math.max(intervalMs, HEARTBEAT_MS)` and timestamp throttling).
  - Clears the marker synchronously on `pagehide` (and on `stop()`); re-establishes the marker and Web Lock on BFCache `pageshow` (`ev.persisted === true`).
  - Uses `navigator.locks` (when available) to hold a per-tab Web Lock while alive and probe leftover markers with `{ ifAvailable: true }` on startup. When Web Locks are unavailable (`locks: null`), fresh markers younger than `staleMs` (default `3 * intervalMs`) are deferred and re-checked rather than immediately treated as crashed, preventing false reports on live sibling tabs while still catching crashed tabs once their heartbeat goes stale.
  - Emits each orphaned marker as `obs.event('session.unclean-exit', { session, address: scrubText(address), at, memory })`, validates/drops corrupted JSON entries, and wraps all `localStorage` calls so restricted or full storage never throws.
- `packages/obs/src/unclean-exit/watch.test.ts`: 7 Node unit tests covering stale marker reporting, `pagehide` / BFCache `pageshow` lifecycle, once-per-second heartbeat throttling with updated context/memory, live sibling preservation both with Web Locks and without Web Locks (`locks: null`), deferred detection of recently crashed tabs without Web Locks, address scrubbing, corrupt markers, and throwing storage.
- `packages/obs/src/unclean-exit/watch.browser.test.ts` & `fixtures/child.html`: 4 Chromium browser tests running `Hub` + `watchUncleanExit` inside real child browsing contexts (destroyed without `pagehide` vs normal `pagehide` close vs live sibling tab) plus real Chromium heartbeat timing.

## Measurements

- **Heartbeat cost (real Chromium, 200 iterations of `writeHeartbeatMarker`):** **`0.0062 ms/s`** (6.2 µs/s vs `0.05 ms/s` budget — ~8× headroom).
- **Real Chromium `CDP Page.crash` end-to-end check (Playwright + Vite):**
  1. Page 1 called `watchUncleanExit(hub)` and was crashed via `Page.crash`.
  2. Page 2 opened on the same origin and received 1 `session.unclean-exit` event carrying `session: "sess-crash-1"`, `address`, `at`, and Chromium JS heap `memory` figures.
  3. Closing Page 2 normally (`page.close()`) and opening Page 3 produced `0` `session.unclean-exit` events.

## Verification

- `pnpm test obs`: 12 test files, 57 tests passed (48 Node + 9 Chromium browser tests, 1.28 s).
- `pnpm --filter @arcward/obs typecheck` & `lint`: 0 errors, 0 warnings.
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files`.

## Notes / follow-ups

- Kept strictly inside `docs/tasks/obs-unclean-exit.md` `owns` (`packages/obs/src/unclean-exit/**`) so this PR does not collide with `#110` (`obs-exact-address`, PR #196) editing `packages/obs/src/index.ts`. Re-exporting `watchUncleanExit` from `packages/obs/src/index.ts` and wiring it into `apps/web` can follow cleanly once `#110` merges.
