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

- Initial pre-PR checks (`node tools/check/src/cli.ts`, `tsc --noEmit` in `@arcward/collector` and `@arcward/web`, `admin-replay-link.test.ts`, `admin-page.test.ts`, `playback.test.ts`, `boot.test.ts`, `flags/crash-replay.test.ts`) passed before final `origin/main` sync and strict `pnpm check` receipt.
