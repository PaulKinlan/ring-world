# 2026-12-09 — `fix-web-skeleton-guards`

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `contracts`)
- **Branch:** `antigravity/fix-web-skeleton-guards`

## What changed

Strictly inside `apps/web/src/skeleton/{flags.ts,wire.ts,frame-yield.ts,flags.test.ts,wire.test.ts}` (100% disjoint from PR #2112's `skeleton.browser.test.ts`):

1. **`apps/web/src/skeleton/flags.ts`:**
   - Guarded `allFlags(null)` and nullish `names`/`all` in `flagsOn()`.
   - Sanitized `sliceSize` (`>= 1` integer — fixing `sliceSize: NaN` skipping deferred flags after slice 0 and fractional `sliceSize: 1.9` indexing `deferred[1.9] === undefined`) and `maxSyncOptIn` (`>= 0` integer, default `2`), guarded nullish `opts`/`flags`, isolated `opts.onStop?.(off)` throws, and degraded cleanly when a custom `yieldFrame` rejects.

2. **`apps/web/src/skeleton/wire.ts`:**
   - Caught `app.started` rejections in `applied` (resolving `false` per contract) and `app.firstFrame` rejections in `statusMessages()` (eliminating unhandled rejections).
   - Rolled back already-registered `configure()` disposers if `startApp(boot)` throws synchronously.
   - Made `skeleton.stop()` idempotent and isolated `app.stop()` in `try/catch`; isolated `off?.()` and `el.remove()` in `statusLine()` teardown, and guarded non-finite `m.pos` / throwing `addressFromView()` in `statusLine()`.
   - Sanitized `NaN`/`Infinity` in `statusText()` and guarded `viewSpeedMps()` against nullish/non-finite inputs, subnormal `dtMs` overflow (`(d / dtMs) * 1000` -> `Infinity`), and extreme `ts0 = 1e308` overflow via component-wise wrapped `safeWrappedDeltaS()`.

3. **`apps/web/src/skeleton/frame-yield.ts`:**
   - Tracked and cleared inner `postRafTimer` on early `finish()` and guarded `cancelAnimationFrame` in `try/catch`.

4. **Tests (`flags.test.ts`, `wire.test.ts`):**
   - Added regression coverage for `NaN`/fractional `sliceSize`, `NaN` `maxSyncOptIn`, rejecting `yieldFrame`, nullish inputs to `applyFlagsStaggered()`/`flagsOn()`/`allFlags()`, non-finite `statusText()`, subnormal `dtMs` overflow, extreme `1e308` `ts0` wrapped/unwrapped speed, and nullish/non-finite `viewSpeedMps()`.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web run typecheck` (browser + node): **PASS**
- `pnpm --filter @arcward/web exec biome check src/skeleton/{flags,wire,frame-yield,flags.test,wire.test}.ts`: **PASS** (`5` files, `0` issues)
- `pnpm --filter @arcward/web exec vitest run src/skeleton/{flags,wire}.test.ts`: **PASS** (**2/2 files, 10/10 tests**, `739 ms`)
- `pnpm --filter @arcward/web run build`: **PASS** (`694 ms`)
