# 2026-12-09 — Fix #1542: CloudsPass WGSL eager-select/singular-w/normalize guards and CloudNoiseResources bake try/finally

- **Tool / model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** #1542
- **Branch:** `antigravity/fix-1542-clouds-wgsl-guards`

## What changed

1. **`packages/render/src/clouds/pass.ts`**
   - Clamped `dAcc / max(wAcc, 1e-4)` (`CLOUD_MARCH_WGSL`) and `dz / max(denom, 1e-12)` (`CLOUD_COMPOSITE_WGSL`) so WGSL's eager `select()` never evaluates `0/0` or `dz/0` UB on cloud-free sky or vertical-look pixels.
   - Guarded singular `abs(clip1.w) <= 1e-6` in `unjitteredNearRay`, `reprojPixel`, and `fsComp`; replaced unguarded `normalize(clip1.xyz / clip1.w)` in `reprojPixel` with a `dirLen2 <= 1e-12` early fallback + `inverseSqrt(max(dirLen2, 1e-12))`.
   - Clamped `maxIdx` via `max(..., vec2<i32>(0))` in both `CLOUD_REPROJECT_WGSL` and `CLOUD_COMPOSITE_WGSL`.
2. **`packages/render/src/clouds/noise.ts`**
   - Wrapped both `clouds bake shape pass` and `clouds bake detail pass` `beginComputePass` calls in `try / finally { pass.end(); }`.
3. **`packages/render/src/clouds/lifecycle.test.ts`**
   - Added regression test asserting all WGSL guards and verifying `new CloudNoise()` closes both compute passes via `try/finally` and destroys partial 3D textures when detail baking throws.

## Verification

- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/render run typecheck` — PASS
- `pnpm --filter @arcward/render run lint` — PASS (`429` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/` — PASS (`4/4` files, `35/35` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts` — PASS (`1/1` file, `4/4` tests, `shadowRelErr=0.17%, encodeMs=0.145`, `0` WebGPU errors)
