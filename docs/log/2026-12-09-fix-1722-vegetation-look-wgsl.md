# 2026-12-09 — Fix #1722: Vegetation-look WGSL eager-select `inverseSqrt(0)` and `pow(0)` UB guards

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Issue:** `#1722`
- **Branch:** `antigravity/fix-1722-vegetation-look-wgsl`

## Changes (strictly inside `packages/render/src/vegetation-look/`)

- `packages/render/src/vegetation-look/foliage.wgsl`:
  - Fixed eager-`select()` `inverseSqrt(0.0)` WGSL UB in shared `foliageSafeNormalize()` (`inverseSqrt(max(len2, 1e-10))`, shared by `trees`, `groundcover`, `terrain`, and `vegetation-look`).
- `packages/render/src/vegetation-look/preview-shader.ts`:
  - Eliminated all 4 `pow(0.0, y)` WGSL UB sites (`pow(up, 0.52)` -> `select(0.0, pow(max(up, 1e-6), 0.52), up > 1e-6)`, `pow(mu, 6.0)`/`pow(mu, 48.0)`/`pow(mu, 4.0)` -> exact multiplications `mu6`, `mu48`, `mu4`).
  - Guarded `a <= 1e-12` before dividing by `a` in `intersectEllipsoid()`.
- `packages/render/src/vegetation-look/vegetation-look.test.ts`:
  - Added static WGSL regression assertions covering both `foliage.wgsl` and `preview-shader.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/render` `tsc --noEmit` & `biome check`: PASS (`0` errors / `0` issues)
- Node `src/vegetation-look/vegetation-look.test.ts`: **1/1 file, 14/14 tests PASS** (`198 ms`)
- Chromium WebGPU `src/vegetation-look/vegetation-look.browser.test.ts`: **1/1 file, 2/2 tests PASS** (`453 ms`, `0` WebGPU validation errors)
