# Session Log: Modularize `apps/web/src/live-presence/boot.ts` (#7059)

- **Issue:** `#7059` (`Refs #5374`)
- **Branch:** `antigravity/web-live-presence-boot-split-7059`

## What changed

Split the 1,447-LOC god file `apps/web/src/live-presence/boot.ts` into cohesive, strictly acyclic `<= 600` LOC submodules under `apps/web/src/live-presence/boot/`, preserving 100% of value/type exports, CSS/Clean-View DOM co-location, WebSocket/heartbeat live-presence behavior, and bundle-diet invariants:

1. `apps/web/src/live-presence/boot/styles.ts` (`434` LOC) — Event/hotkey constants (`LIVE_PRESENCE_EVENT`, `EXPLORER_AVATARS_EVENT`, `LIVE_PRESENCE_HOTKEY_CODE`, `LIVE_PRESENCE_STYLE_ID`, `TICK_INTERVAL_MS`), `LIVE_PRESENCE_CSS`, ref-counted style lifecycle (`acquireLivePresenceStyle`, `releaseLivePresenceStyle`), and `document.body` DOM mount/clipboard helpers (`mountLivePresenceElement`, `copyTextWithFallback`) co-located with Clean View suppression rules (`clean-view-coverage.test.ts`).
2. `apps/web/src/live-presence/boot/helpers.ts` (`231` LOC) — `AttachLivePresenceOptions` & `LivePresenceController` interfaces, URL/ring/sample helpers, `clearElementChildren`, `isCleanViewActive`, and `shouldToggleLivePresencePill`.
3. `apps/web/src/live-presence/boot/dom.ts` (`377` LOC) — `createLivePresenceDom` creating and managing the zero-innerHTML pill & co-explorer drawer DOM, render updates, copy status timer, and listener/node teardown.
4. `apps/web/src/live-presence/boot.ts` (`528` LOC; was `1,447` LOC) — Barrel re-exporting all original symbols and orchestrating `attachLivePresence(app, opts)` (`createLivePresenceClient`, activity tracking, keyboard/lifecycle listeners, ring updates, and `stop()`).
5. `apps/web/src/live-presence/boot-barrel.test.ts` (`90` LOC) — Regression tests locking runtime export parity (`25/25` values), `<= 600` LOC ceiling per module, and acyclic module import DAG.
6. `tools/check/src/ratchets/god-files-allowlist.json` — Removed `"apps/web/src/live-presence/boot.ts": 1447` (`-1,447` cap LOC).

## Checks & measurements

### Stage-1 (`--strict --browser=none`, `0` Chromium)
- Merged `origin/main@8689e69f1` cleanly (`6a22912e2`), keeping `tools/check/src/ratchets/god-files-allowlist.json` synced with all prior graduations removed alongside `apps/web/src/live-presence/boot.ts`.
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` on `6a22912e2`:
  - `repo checks`: `24/24` passed in `4.0 s` (including `hud-z-ladder`, `no-aw-ui-hidden`, `ui-hygiene`, `dead-code`, `max-loc`, and `ratchets`).
  - `typecheck, lint, Node tests, and build (affected)`: `7/7` tasks passed in `33.41 s` (`@arcward/web:test:node` `499` files / `2,977` tests passed including `src/flags/clean-view-coverage.test.ts`, `src/live-presence/live-presence.test.ts`, `src/live-presence/boot-barrel.test.ts`, `src/scenic-tour/routes-barrel.test.ts`, and `dev/worklet-dist.test.ts`).
  - `bundle-budget ratchet (post-build)`: passed.
  - `pnpm check passed on 6a22912e2 in 38 s`.
- Updated this log and re-verified `env -u CI pnpm check --strict --browser=none` on the final Draft PR commit (`b8b19c4af` in `9 s`).

### Stage-2 (merged `origin/main@51f8da5b5`, full check incl. browser tests)
- Merged `origin/main@51f8da5b5` cleanly (`dba6a284e`).
- `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check` on `dba6a284e`:
  - `repo checks`: `24/24` passed in `4.7 s`.
  - `typecheck, lint, Node tests, and build (affected)`: `7/7` tasks passed in `36.6 s` (`@arcward/tool-check:test:node` `33` files / `242` tests; `@arcward/web:test:node` `499` files / `2,979` tests).
  - `bundle-budget ratchet (post-build)`: passed.
  - `browser tests (full: @arcward/collector)`: `2/2` tasks passed in `6.6 s` (`1/1` bundled CSP/first-frame browser test).
  - `browser tests (targeted: @arcward/web, 9 affected + 3 smoke test(s))`: `11` files / `47` tests passed in `10.0 s`.
  - `browser tests (targeted copy fallback: @arcward/web)`: `6` files / `31` tests passed in `6.9 s`.
  - `pnpm check passed on dba6a284e in 66 s` (`CHROMIUM_PROCS=0`).
- Synced this log and re-verified exact-head `env -u CI pnpm check` on the final commit before marking `PR #7060` ready.
