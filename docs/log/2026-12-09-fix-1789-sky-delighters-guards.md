# 2026-12-09 — Fix #1789: `render/sky-delighters` WGSL quad-index/`u32` guards, standalone scissor/view/destroy cleanup, and schedule non-finite/overflow guards

**Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
**Branch:** `antigravity/fix-1789-sky-delighters-guards`
**Issue:** `#1789`

## What changed
- **`packages/render/src/sky-delighters/delighters.wgsl`**:
  - Clamped `u.quads` indexing with `min(inst, 8u)` in `vs` and `min(in.quadIdx, 8u)` in `fs` (`array<DelighterQuad, 9>`).
  - Guarded `let kind = u32(max(q.d.x + 0.5, 0.0));` against negative float-to-`u32` WGSL UB.
- **`packages/render/src/sky-delighters/pass.ts`**:
  - Restricted `setScissorRect(0, 0, fbW, fbH)` restoration in `finally` to shared passes (`!ownPass && scissorApplied && pass`), eliminating wasted restore on standalone passes and preventing a throwing `setScissorRect` from skipping `pass?.end()` or leaking views.
  - Nested `try { pass?.end(); } finally { clear #color.view & #depth.view }` on standalone passes so a throwing `end()` cannot pin stale frame views.
  - Wrapped `paramsBuffer?.destroy()` in `try/catch` inside `init()` error cleanup and `destroy()`.
- **`packages/render/src/sky-delighters/schedule.ts`**:
  - Sanitized non-finite `ring.star.angularRadiusRad` (clamped `[0.003, 0.5]`) and `ring.star.colorRGB` channels in `evaluateCoronaInto()`.
  - Guarded `absS` float64 overflow in `evaluateArchStormsInto()` (`Number.isFinite(rawAbsS)` before `floorMod`).
  - Guarded `!Number.isFinite(localT)` on huge `timeS` (`1e308`) in both `evaluateMeteorsInto()` and `evaluateArchStormsInto()`.
- **`packages/render/src/sky-delighters/pass.test.ts`**:
  - Added regression test covering WGSL bounds/`u32` guards, throwing `end()` view cleanup, throwing `destroy()` isolation, and `evaluateCoronaInto`/`evaluateMeteorsInto`/`evaluateArchStormsInto` non-finite/overflow inputs.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec biome check .`: PASS (`454` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-delighters/`: PASS (`3/3` files, `17/17` tests, `227 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-delighters/pass.browser.test.ts`: PASS (`1/1` file, `3/3` tests, `356 ms`, `warm frame CPU 0.125 ms`, `0` WebGPU validation errors)
