# 2026-12-09 — Fix #2839: Render `f16` Phase Precision, `wingtip-trails` PRNG Spread & Zero-Alloc / Rule-9 Compliance

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/fix-2839-render-f16-phase-prng-and-allocs`
- **Issue:** `Closes #2839`

## Fixes Applied

1. **`reef-shoals` (`#2777`) & `sand-devils` (`#2806`) — Metal 3 `f16` varying phase quantization:**
   - Updated `packages/render/src/reef-shoals/reef-shoals.wgsl` and `packages/render/src/sand-devils/sand-devils.wgsl` so vertex outputs carry bounded `phase in [0, 2pi]` in the `f16` varying (`traits.z` / `optics.w`), computing `animT * rate + phase` in full `f32` inside `fsReefShoal` / `fsSandDevil`.
   - Updated `packages/render/src/reef-shoals/pass.ts` and `packages/render/src/sand-devils/pass.ts` to use `floorMod(safeTimeS, 4096)`.
   - Added midday (`timeS = 43_200 -> 43_200.6`) animation regression assertions on real `f16` hardware in both `pass.browser.test.ts` files.

2. **`wingtip-trails` (`#2794`) — PRNG bit-shift collapse:**
   - Added `mixHashU32(h, salt)` in `packages/render/src/wingtip-trails/placement.ts` replacing all truncated `h >>> 4 / 8 / 12 / 16` calls with full 24-bit `[0, 1)` mixes across `heading` offset, `speedMps`, `jitterS`, `jitterU`, `altM`, `wingHalfSpanM`, `baseRibbonW`, `curveAmpM`, `curlFreq`, `phase01`, `density`, and `climbDropM`.
   - Added attribute-spread & positive/negative `climbDropM` regression assertions in `packages/render/src/wingtip-trails/pass.test.ts`, and adjusted Option B land-strip camera framing in `pass.browser.test.ts` so randomized `jitterU` trails stay inside the camera frustum.

3. **`airglow-limb` (`#2782`) & `nacreous-clouds` (`#2809`) — Zero-alloc pack results & Rule-9 `measureBudget`:**
   - Added `Mutable*PackResult` inside `AirglowLimbScratch` / `NacreousCloudsScratch` (`model.ts`) mutated in-place via `writeResult(...)` (`0` per-frame heap allocations in `encode()`).
   - Removed raw `performance.now()` / `lastEncodeCpuMs` from both `pass.ts` files, added `!ctx.frameUniforms` guards and nested `try { rp?.end(); } finally { ... }` cleanup.
   - Switched both `pass.browser.test.ts` CPU encode benchmarks to `@arcward/perfkit` `measureBudget` (`normalisedMs` with Rule-9 `10x` cap, `0` `isSoftwareWebGpuAdapter` skips).

## Verification & Measurements

- `pnpm exec biome check packages/render/src/{reef-shoals,sand-devils,wingtip-trails,airglow-limb,nacreous-clouds}/`: **0 issues (22 files)**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `pnpm --filter @arcward/render exec vitest run --project node src/reef-shoals/ src/sand-devils/ src/wingtip-trails/ src/airglow-limb/ src/nacreous-clouds/`: **5/5 files, 25/25 PASS**
  - `[sand-devils] CPU warm pack: normalised=0.0220 ms`
  - `[reef-shoals] CPU warm pack: normalised=0.0119 ms`
  - `[airglow-limb] packAirglowLimbInto: 783.3 ns/frame`
  - `[nacreous-clouds] packNacreousCloudsInto: 838.1 ns/frame`
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated ...` (Apple Metal 3 `f16=true, sw=false`): **5/5 files, 12/12 PASS**
  - `reef-shoals`: `p50=0.0394 ms` (`timeS=43_200` PASS)
  - `sand-devils`: `p50=0.0294 ms` (`timeS=43_200` PASS)
  - `wingtip-trails`: `p50=0.0681 ms`
  - `airglow-limb`: `norm=0.0233 ms/frame` (`raw=0.0233 ms`, `factor=1.00`)
  - `nacreous-clouds`: `norm=0.0278 ms/frame` (`raw=0.0278 ms`, `factor=1.00`)
- `node tools/check/src/cli.ts`: **all 16 repo checks PASS**
- `pnpm --filter @arcward/web build`: **PASS**
