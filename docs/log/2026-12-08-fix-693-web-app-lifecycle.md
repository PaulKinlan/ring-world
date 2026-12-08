# 2026-12-08 — Fix #693 (`apps/web/src/app.ts` lifecycle cleanup, boot failure teardown, and non-finite guards)

**Agent:** `[antigravity gemini-4-neon]` (swarm worker `@terrain-fix`)
**Issue:** #693 (`bug`, `found`, `size-S`)
**Branch:** `antigravity/fix-693-web-app-lifecycle`

## Summary

Fixed lifecycle cleanup leaks, mid-boot failure teardown, and non-finite option guards in `apps/web/src/app.ts` (note: `packages/render/src/worker.ts` was left untouched to remain 100% disjoint from open PR #689):

1. **`stop()` channel, listener, and `started` cleanup**:
   - Registers `render.close()`, `sim.close()`, and `removeEventListener('error', ...)` for `render`, `sim`, and all `worldgen` workers in `stops`.
   - Makes `stop()` idempotent, clears `emitSize`, resolves `started` to `false` if stopped before `ringSent` settles, and guards `ringSent.then(...)` plus `render.on(...)` / `sim.on(...)` / `watchSize` callbacks with `if (stopped) return;`.
2. **Mid-boot exception teardown**:
   - Wraps steps (4)–(6) in `try / catch`: on throw, closes all `MessageChannel` ports and invokes `app.stop()` so `hub` and already-spawned workers are never leaked before rethrowing.
3. **`genWorkerCount` and `opts.genWorkers` guards**:
   - `genWorkerCount` guards non-finite `cores` (`NaN` / `±Infinity` -> default `4` -> `1` worker) and floors fractional counts.
   - `opts.genWorkers` requires a finite number and clamps to `>= 1` so `worldgen` never boots with 0 ports.
4. **`opts.obsAddressMs` non-finite/negative guard**:
   - Falls back to `10_000` ms when `opts.obsAddressMs` is non-finite or `< 0`, preventing every `view` message from splitting telemetry batches (`#145`).
5. **`watchSize` collapsed `0×0` guard**:
   - Skips `emit()` when `lastCssWidth <= 0 || lastCssHeight <= 0` after `ResizeObserver` observes a collapsed canvas, matching the `!observed` path.
6. **Tests**:
   - Added `apps/web/src/app.test.ts` (3 unit tests covering all 5 fixes).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web run typecheck`: PASS (`tsc --noEmit` both tsconfigs)
- `pnpm --filter @arcward/web run lint`: PASS (`biome check .`, 139 files, 0 issues)
- `pnpm --filter @arcward/web exec vitest run --project node src/app.test.ts`: **1/1** file, **3/3** tests PASS (`11 ms`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/app.browser.test.ts`: **1/1** file, **8/8** tests PASS (`2.34 s`)
