# 2026-12-12: Infra Wave 35 — Deterministic Crash Replay Link (`Closes #5454, Refs #5422`)

- **Branch:** `antigravity/infra-5454-crash-replay-link` (from `origin/main` `1f8890da6`)
- **Task Spec:** `docs/tasks/infra-deterministic-crash-replay-link.md`
- **Owner:** `[antigravity gemini-flash-next]` (`player-controller`)

## Summary of Changes

1. **Collector validated Replay Locally URL builder & trace extractor (`apps/collector/src/routes/admin-replay-link.ts`, `admin-page.ts`, `admin-replay-link.test.ts`):**
   - Added `MAX_REPLAY_URL_PARAM_CHARS = 8192`, `extractReplayTraceFromRecord`, `buildLocalReplayUrl`, and pure-DOM `buildAdminReplayClientScript()`.
   - Strictly restricts `localOrigin` to `http://localhost[:port]` or `http://127.0.0.1[:port]` (default `http://localhost:5173`, or `''` relative), validates `/r/` or `/w/` paths with no `..`, control/whitespace characters, backslashes, or `#`, guarantees `flags=crash-replay` is merged case-insensitively, validates base64url payloads (`[A-Za-z0-9_-]+`), rejects prototype-polluted keys (`__proto__`, `constructor`, `prototype`), and returns `truncated: true` omitting `replay=` above `8192` chars so operators use the Copy Trace fallback.
   - Wired pure-DOM `Replay` column + `Replay Locally` (`target="_blank" rel="noopener noreferrer"`) / `Open Ring` + `Copy` / `Copy Trace` actions into `errors` and `reports` views inside `admin-page.ts` (`1361 <= 1372` LOC frozen cap, zero `innerHTML`).
2. **Web deterministic `?replay=` URL parser & tick player (`apps/web/src/crash-replay/playback.ts`, `playback.test.ts`):**
   - Added `REPLAY_QUERY_PARAM = 'replay'`, `parseReplayParam`, and `createCrashReplayPlayer` decoding via `@arcward/sim`'s `decodeCrashReplay`, applying `anchor` once via `onAnchor`, dequantizing `moveX`/`moveY`/`dLookX`/`dLookY`/`dWheel` identically to `replayCrashTrace` using `REPLAY_MOVE_QUANT`, `REPLAY_LOOK_QUANT`, `REPLAY_WHEEL_QUANT` into a pre-allocated reusable scratch object (`0` per-tick allocations), and supporting `play()`, `pause()`, `stepOnce()`, `stop()`, and `state()`.
3. **Web dev/preview URL `?replay=` boot integration (`apps/web/src/crash-replay/boot.ts`, tested in `playback.test.ts` alongside `boot.test.ts`):**
   - Updated `attachCrashReplay` to detect `?replay=<base64url>` strictly on dev/preview hosts (`isDevOrPreviewHost`), wait for `app.started`, apply `anchor` to `app.sim.send` (`setRing`, `setMode`, `setFlySpeed`, `setTime`, optional `setTimeScale`), drive `app.input` (`setExternalMove`, `addLook`, `adjustSpeed`) and mode/speed changes across ticks, and mount an accessible dismissible status bar (`.aw-crash-replay-bar` with `role="status"`, `44x44` Pause/Dismiss `.aw-crash-replay-btn` targets, `.aw-clean`, `prefers-reduced-motion`, `forced-colors`, `--aw-z-hud-pill: 15`) with ref-counted stylesheet cleanup in `stop()`.

## LOC & File Budgets

- `apps/collector/src/routes/admin-replay-link.ts`: `253` LOC (`<= 600`)
- `apps/collector/src/routes/admin-page.ts`: `1361` LOC (`<= 1372` frozen cap)
- `apps/web/src/crash-replay/playback.ts`: `302` LOC (`<= 600`)
- `apps/web/src/crash-replay/boot.ts`: `554` LOC (`<= 600`)

## Checks & Measurements

- **Off-GPU Strict Check (`e9f6c5707`, synced on `origin/main` `ca00807fe`):** `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on e9f6c5707 in 28 s` (`20/20` repo checks in `3.4 s`; `8/8` Turbo tasks `0` cached in `24.45 s` — `@arcward/collector` `lint` `162` files & `59/59` / `432/432` tests incl. `admin-replay-link.test.ts` `5/5` and `admin-page.test.ts` `8/8`; `@arcward/web` `lint` `1396` files & `372/372` / `2290/2290` tests incl. `playback.test.ts` `6/6`, `boot.test.ts` `2/2`, `flags/crash-replay.test.ts` `4/4`, `clean-view-coverage.test.ts` `3/3`; `vite build` `2.43 s`; `collector build` `1.8 s`; `bundle-budget: passed`).
- **Final Sync & Strict Check:** Merged `origin/main` (`3944e1347`, incl. `#5514` flag lifecycle governance, `#5523` browser flake fix, and `#5527` bundle-budget fix) and executed uncached `ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` against `HEAD` (exact receipt comment posted on `PR #5519`).
