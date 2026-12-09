# 2026-12-09 — `feat(web/echo-stones)` live `?flags=echo-stones` `EchoStonesPass` render-bridge (#1921)

- **Agent:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Issue:** `#1921` (`#4382` `@coordinator` assignment, follow-up to `#1720` & `#193`)
- **Branch:** `antigravity/feat-web-echo-stones-render-bridge`

## What Was Done

1. **Auto-discovered worker render-bridge** ([`apps/web/src/echo-stones/render-bridge.ts`](../../apps/web/src/echo-stones/render-bridge.ts)):
   - Exported `attachEchoStonesRenderBridge(scope, baseHooks)` matching the `#1644` `import.meta.glob` discovery convention in `apps/web/src/workers/render-bridges.ts` (`0` edits to `workers/render.ts`).
   - Added `isEchoStonesPortMessage`, `createEchoStonesSender`, and strict `sanitizeEchoStoneRenderItems` boundary validation (closed `ECHO_TIMBRES`/`ECHO_CADENCES`, clamped `patina`/`activation`/`scale`, finite `RingPos` and unit-normalized optional `normal`, `MAX_VISIBLE_ECHO_STONES = 48`).
   - Pushes batches and `reducedMotion` to duck-typed `EchoStonesPassTaker` passes, replays state cleanly across WebGPU device loss (`onPasses`), and clears/isolates stones across ring switches (`onRing`). Strictly dormant (`0` allocations/calls) when `?flags=echo-stones` is off.
2. **Main-thread relay outside `boot.ts`** ([`apps/web/src/echo-stones/render-relay.ts`](../../apps/web/src/echo-stones/render-relay.ts)):
   - Subscribes to `ECHO_STONES_EVENT`, `A11Y_SETTINGS_CHANGE_EVENT`, OS `prefers-reduced-motion` (`matchMedia`), and `app.onRingChange` cleanly without modifying `apps/web/src/echo-stones/boot.ts` (`#1888`/`#1848` conflict-free).
   - Converts active playback pulse, nearest proximity shimmer, patina, and timbre/cadence into deduplicated `EchoStoneRenderItem[]` payloads, clearing and closing cleanly on `stop()`.
3. **Flag wiring** ([`apps/web/src/flags/echo-stones.ts`](../../apps/web/src/flags/echo-stones.ts)):
   - Added `configure(boot)` to create a private `MessageChannel` and transfer `__arcwardEchoStonesPort` exclusively to the first `'render'` worker (with clean abort disposal), and updated lazy `apply(app)` to attach `attachEchoStonesRenderRelay` before `attachEchoStones(app)` so initial `ECHO_STONES_EVENT` snapshots are never missed.
4. **Tests** ([`apps/web/src/echo-stones/render-bridge.test.ts`](../../apps/web/src/echo-stones/render-bridge.test.ts)):
   - Covers `render-bridges` auto-discovery, dormant bare-`/` behavior, strict payload sanitization, `MessagePort` delivery, `onPasses` recovery replay, `onRing` isolation, relay deduplication, `A11Y_SETTINGS_CHANGE_EVENT` + OS `prefers-reduced-motion` sync, `configure(boot)` render-worker scoping, and `@arcward/perfkit` `measureBudget` (`< 2 ms` CI 10x cap on `0.2 ms` real budget). Left `flags/echo-stones.test.ts` untouched to preserve `0` overlap with `PR #1848`.

## Verification

- Verified cleanly via `biome check`, `@arcward/web typecheck`, `@arcward/web` Node vitest (`src/echo-stones/` + `src/flags/echo-stones.test.ts` + `src/workers/render-bridges.test.ts`), `tools/check`, `pnpm turbo typecheck lint --affected`, and `@arcward/web build`.
