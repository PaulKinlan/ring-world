# 2026-12-09 — `fix-2013-web-instant-class-switch-guards`

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `contracts`)
- **Issue:** `#2013` (`bug(web/instant-class-switch): guard ts0 overflow, URL hash query insertion, ground-sampler throws & nullish inputs`)
- **Branch:** `antigravity/fix-2013-web-instant-class-switch-guards`

## What changed

Strictly inside `apps/web/src/instant-class-switch/{swap.ts,transform.ts,swap.test.ts,transform.test.ts}`:

1. **`apps/web/src/instant-class-switch/transform.ts`:**
   - Fixed `absS(rawPos)` float64 overflow/precision loss in `projectRingSpawn()` on large finite `pos.ts0` (`> Number.MAX_SAFE_INTEGER / 64` or `1e308`) by wrapping `rawPos.ts0` modulo `oldCircumference / TILE_BASE_M` and `rawPos.s` modulo `oldCircumference` before computing `arcFraction`.
   - Guarded nullish `oldSpec`, `newSpec`, `pos`, `look`, and `kept`, and isolated `tAt()`/`timeForT()` errors in `computeHotSwapTransform()`.
   - Fixed `appendKeptQueryExtras()` so preserved query parameters (`telemetry`, `q`, `tour=1`) are inserted *before* any existing `#fragment` in `url`, and normalized missing leading `#` on `kept.hash`.

2. **`apps/web/src/instant-class-switch/swap.ts`:**
   - Isolated `getGround()` rejections and `heightAt()` / `ringContext(spec)` throws (`defaultGetGround()`, `resolveGround()`, `sampleGroundSeaLevel()`) so transient terrain errors degrade cleanly to `FLAT_GROUND` (`0 m`) instead of aborting a ring class switch.
   - Sanitized `pos.ts0`, `pos.s`, `pos.u` before calling `oldGround.heightAt()`.
   - Guarded nullish `opts`, nullish `swapOpts`, empty/non-string `ringClass`, nullish `app.address`, and non-array `app.flags`.

3. **Tests (`swap.test.ts`, `transform.test.ts`):**
   - Added regression tests covering multi-wrap safe-integer and `1e308` `pos.ts0`, nullish inputs, `#fragment`-safe query insertion, `getGround()` rejections, `heightAt()` throws, non-finite `pos` sanitization before terrain sampling, and nullish `opts`/`swapOpts`/empty `ringClass`.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web exec tsc --noEmit` (browser + node): **PASS**
- `pnpm --filter @arcward/web exec biome check src/instant-class-switch`: **PASS** (`5` files, `0` issues)
- `pnpm --filter @arcward/web exec vitest run src/instant-class-switch/`: **PASS** (**2/2 files, 13/13 tests**, `152 ms` test time)
- `pnpm --filter @arcward/web run build`: **PASS** (`770 ms`)
