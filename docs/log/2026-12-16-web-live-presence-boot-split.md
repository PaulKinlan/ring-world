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
- Pending commit + clean `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`.
