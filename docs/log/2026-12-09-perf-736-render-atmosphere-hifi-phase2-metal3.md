# Session log: perf-736-render-atmosphere-hifi-phase2-metal3

- **Tool / Model:** Antigravity (`worldgen-terrain`, `[antigravity hydrogen-l-tf-high]`)
- **Branch:** `antigravity/perf-736-render-atmosphere-hifi-phase2-metal3` (`Refs #736, #2280`)
- **Scope (`4` changed/added files, `0` edits outside `packages/render/src/atmosphere-hifi/{froxel.wgsl,hifi-sky.wgsl,pass.ts,guards.test.ts}` and this log):**
  - `packages/render/src/atmosphere-hifi/froxel.wgsl`
  - `packages/render/src/atmosphere-hifi/pass.ts`
  - `packages/render/src/atmosphere-hifi/hifi-sky.wgsl`
  - `packages/render/src/atmosphere-hifi/guards.test.ts`

## What Changed

1. **`froxel.wgsl` (`buildFroxel`) + `pass.ts` (`AtmosphereHifiPass.encode`):**
   - Switched `buildFroxel` workgroup geometry from `@workgroup_size(8, 8, 1)` (only `8` workgroups across `32x16` hero froxels) to `@workgroup_size(4, 4, 1)` (`32` workgroups) and matched `cp.dispatchWorkgroups(Math.ceil(cfg.froxelW / 4), Math.ceil(cfg.froxelH / 4))` in `pass.ts`.
   - Hoisted per-ray invariants outside the slice loop: `airM`, `invAirM`, `invRayH`, `invMieH`, `invOzW`, LUT texel `transVScale`/`transVOff`/`msVScale`/`msVOff`, quadratic `sliceScale = u.slab1.w * invDenom * invDenom` (`tSliceEnd = min(sliceScale * (fs * fs), maxDist)`), and `lowSunWeight`/`shaftBlend`/`activeShafts` + linear shaft coordinates (`sBase`, `sStep`, `uBase`, `uStep`) so noon frames skip `sin`/`cos` shaft math and dusk frames eliminate per-slice divisions.

2. **`hifi-sky.wgsl` (`hskyVnoise2`, `hskyStarLayer`, `hskyStarfieldVisible`, `hskyEvalStar`):**
   - Folded constant `9137u` / `17u` / `seed` arithmetic in `hskyVnoise2` (`const VNOISE_Z: u32`) and `hskyStarLayer` (`baseU`, `seedBias`) modulo `2^32` (exact integer identity).
   - Added an early sky-cover / star-weight rejection guard (`if (skyCover >= 0.85 || starWeight <= lo1) { return vec3<f32>(0.0); }`) before `smoothstep` in `hskyStarfieldVisible`.
   - Added a branch-free far-sun fast path in `hskyEvalStar` (`cosStar <= 0.985 && starAlpha <= 0.008` in `kind == 1u`, and `cosStar <= 0.98 && effAlpha <= 0.004` in `kind == 0u`), keeping the exact night early-exit intact (`if (glareBase <= 0.0 && cosStar <= cos(min(starAlpha + 0.02, HSKY_PI)))`).

3. **`guards.test.ts`:**
   - Added regression assertions pinning `@workgroup_size(4, 4, 1)`, hoisted froxel invariants, folded `VNOISE_Z`/`seedBias` hashes, early `skyCover`/`starWeight` gate, far-star glare branch, and mocked `AtmosphereHifiPass.encode` `[8, 4, 1]` froxel dispatch for `32x16` hero froxels.

## Apple Metal 3 Measurements & Parity (`orbital`, single-pass-per-submit, `n = 72` per side)

1. **Isolated Sub-Pass ABBA (`2560x1440` `orbital` noon/dusk/night):**
   - `froxel` (`F_wg44_match` `@workgroup_size(4, 4, 1)` + hoisted invariants + `/4` dispatch):
     - `noon`: p10 `0.0184 -> 0.0172 ms` (**`-6.78%`**), p50 `0.0202 -> 0.0185 ms` (**`-8.84%`**), `diffPx = 0`
     - `dusk`: p10 `0.0159 -> 0.0150 ms` (**`-5.78%`**), p50 `0.0163 -> 0.0159 ms` (**`-2.31%`**), `diffPx = 0`
     - `night`: p10 `0.0130 -> 0.0121 ms` (**`-6.73%`**), p50 `0.0133 -> 0.0124 ms` (**`-6.86%`**), `diffPx = 0`
   - `hifi-sky`:
     - `S_starDualCut` (`hskyEvalStar` far-angle cut): `noon` p10 `0.1624 -> 0.1572 ms` (**`-3.18%`**) / p50 `0.1717 -> 0.1645 ms` (**`-4.17%`**, `diffPx = 0`), `dusk` p10 `0.1859 -> 0.1847 ms` (`-0.60%`, `diffPx = 6`, `maxAbs = 6.1e-5`).
     - `S_hashFold` (`VNOISE_Z` + `seedBias`): `noon -0.76%` p10 / `-0.65%` p50, `dusk -0.92%` p10 / `-1.30%` p50, `night -0.64%` p50 (`diffPx = 0` across all 3).
   - **Combined `origin/main` vs `HEAD` `rgba16float` Parity (`2560x1440`, `3,686,400` px):**
     - `noon`: `diffPx = 0`, `gt1e3 = 0`, `maxAbs = 0`
     - `dusk`: `diffPx = 6`, `gt1e3 = 0`, `maxAbs = 0.00006103515625` (`<= 1` fp16 ULP)
     - `night`: `diffPx = 0`, `gt1e3 = 0`, `maxAbs = 0`
   - **Combined `origin/main` vs `HEAD` ABBA (`final-verify.mts`, `n = 72`):**
     - `2560x1440`: `froxel` p10 `-1.22%` (`noon`) / `-21.46%` (`dusk`) / `-15.52%` (`night`); `hifi-sky` p10 `-7.84%` (`noon`, `0.1778 -> 0.1639 ms`) / `-3.66%` (`dusk`, `0.2209 -> 0.2128 ms`) / `-7.58%` (`night`, `0.3029 -> 0.2799 ms`).
     - `1920x1080`: `froxel` p10 `+5.11%` (`noon`) / `-20.92%` (`dusk`) / `-16.44%` (`night`); `hifi-sky` p10 `-5.06%` (`noon`, `0.1037 -> 0.0985 ms`) / `-2.66%` (`dusk`, `0.1191 -> 0.1159 ms`) / `-23.65%` (`night`, `0.1686 -> 0.1287 ms`).

2. **Dropped Variants (not kept):**
   - `inverseSqrt` in `hifi-sky.wgsl` `fs`: regressed `+2.77%` noon p10 (`0.1657 -> 0.1702 ms`).
   - Replacing `if (cosStar > 0.99) acos else hskyFastAcos` with native `acos`: regressed `+2.71%..+5.47%` (`7,782` fp16 diffs).
   - `discard;` on `depth <= 0.0` in `apply.wgsl`: regressed `+37.7%..+42.7%` on Metal 3 TBDR.
   - `hifiSampleSkyView` collapsed algebra in `common.wgsl`: regressed dusk/night (`+9.84%` dusk p10 / `+2.68%` night p10).
   - Scalar `hskyHash1u` in `hskyVnoise2`: diluted vectorized hash gains at night (`+0.15%` 1080p night).

## Verification

- `pnpm --filter @arcward/render exec biome check src/atmosphere-hifi/` — PASS (`25` files, `0` fixes)
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/` — PASS (`6/6` files, `31/31` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts` (real Apple Metal 3) — PASS (`1/1` file, `8/8` tests; golden `atmo-hifi-seam-128x72.json` `0.02%` pixels differ)
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/web build` — PASS (`938` modules, `1.80s`)
