# 2026-12-09 — `fix(render/galactic-band)` Option B end-cap occlusion, zero-alloc `encode()`, and Rule-9 browser budget (`Closes #2681`)

Tool / model: Antigravity (`light`)
Branch: `antigravity/fix-2681-galactic-band-endcap-allocs-and-budget` (from `origin/main` `0c2db9ac`)
Closes: `#2681`

## Summary

Resolved all three post-merge review blockers from `#2635` in `packages/render/src/galactic-band/`:

1. **Option B O'Neill cylinder axial end-cap occlusion (`galactic-band.wgsl`, `model.ts`):**
   - In `gbOpenSpaceMask`, split the `if (a <= 1e-12 || disc < 0.0)` early exit so rays parallel to the cylinder axis (`a <= 1e-12`) inside a capped cylinder (`isCapped && abs(u0Norm) <= 1.0 && cCyl >= 0.0`) return `0.0` (solid end-cap) instead of `1.0` (deep space).
   - Tightened the end-cap hit guard from `tCap > 0.0 && tCap < tRing` to `tCap >= 0.0 && tCap < tRing` so exact boundary cameras (`u0Norm = ±1.0`) also occlude cleanly.
   - Added pure-TS mirror `evaluateGalacticOpenSpaceMask` in `model.ts` and unit/WGSL + WebGPU browser pixel regression tests verifying `0.0` mask and `0` leaked center pixels along `dir = (0, ±1, 0)`.

2. **Zero per-frame heap allocations in `encode()` (`pass.ts`):**
   - Replaced per-frame `makeSkyCameraSetup(...)` calls with pre-allocated `#skyCamScratch = new Float32Array(16)` populated via zero-alloc `writeSkyCameraUniforms(..., this.#skyCamScratch, 0)` from `../sky/geometry.ts`.
   - Replaced the per-frame 17-field `GalacticBandUniformInput` object literal with a pre-allocated mutable `#uniformInputScratch` struct reused across every drawn frame.

3. **Rule-9 normalized browser encode budget (`pass.browser.test.ts`):**
   - Replaced the unnormalized raw `expect(p50).toBeLessThan(1.0)` wall-clock assertion with `@arcward/perfkit` `measureBudget` (`normalisedMs / framesPerRound < 5.0` ms, representing 10x CI headroom over the `< 0.5 ms` real 1080p frame budget, with printed normalized/raw timings and zero raw `performance.now()` in tests).

## Verification

- `pnpm exec biome check packages/render/src/galactic-band/`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/galactic-band/` (`6/6` PASS)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/galactic-band/pass.browser.test.ts` (Apple Metal 3 real GPU)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`
