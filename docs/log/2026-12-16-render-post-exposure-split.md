# Task log: `#7038` — Modularize `packages/render/src/post/exposure.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7038` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-post-exposure-split-7038` (`origin/main@687a6e62d` merged)

## Summary

Split the monolithic `packages/render/src/post/exposure.ts` (924 LOC) into a strictly acyclic three-module layout with zero `performance.now()` calls, zero post-warmup allocations, and bit-for-bit identical WGSL shader outputs, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-924` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/post/exposure-wgsl.ts` | Composed histogram accumulation WGSL and non-subgroup / SIMD32+ subgroup reduction WGSL builders | 197 |
| `packages/render/src/post/exposure-math.ts` | Exposure constants, option/range/result types, Rec.709 luminance, physical ring range derivation, CPU histogram/reduction/adaptation math | 402 |
| `packages/render/src/post/exposure.ts` | `ExposureStage` compute pass facade (`initPipelines`, `prepare`, `encode*`, `destroy`), `ExposureEncodeOptions`, and public re-exports | 395 |
| `packages/render/src/post/exposure-split.test.ts` | Node parity & invariant locks (<= 600 LOC, 0 `performance.now()`, acyclic DAG, export/method parity, WGSL SHA-256 locks) | 118 |

## Invariants preserved

- **WGSL SHA-256 parity:**
  - `EXPOSURE_HISTOGRAM_WGSL`: `3e74d7659626769ebf54cb5d1ee972c6ed9d8e3dc02b9e638c8477f11a676195`
  - `EXPOSURE_REDUCE_WGSL`: `3182a6d358bb6a0b361f178f448d2dbfd211594f19c7484533c1363ff460ed7c`
  - `EXPOSURE_REDUCE_SUBGROUP_WGSL`: `7c7c9af3434b71965d867a71f9cf4cefd1ec970ac60753b5196337b00fcc9ca9`
- **Public API parity:** All exports (`ExposureStage`, `ExposureEncodeOptions`, constants, types, WGSL exports/builders, and CPU reference functions) preserved unchanged from `packages/render/src/post/exposure.ts`.
- **Compute pass discipline:** Compute pass creation and dispatch remain directly in `exposure.ts` with zero per-frame allocations after warm-up.

## Verification

### Stage-1 (no Chromium)

- `pnpm exec biome check --write packages/render/src/post/exposure*.ts tools/check/src/ratchets/god-files-allowlist.json` — passed
- `pnpm --filter @arcward/render exec tsc --noEmit` — passed
- `pnpm --filter @arcward/render exec vitest run --project node src/post/ src/device/subgroups.test.ts src/device/pipeline-constants.test.ts` — 10 files, 93 tests passed (`4.69s`)
- `env -u CI pnpm check --strict --browser=none` — passed on `242bd0a67` in `46 s` (10/10 tasks, 24/24 repo checks, `bundle-budget`)

### Stage-2 (Chromium / Apple Metal-3 WebGPU, merged `origin/main@687a6e62d`)

- `env -u CI pnpm check` — passed on `eb57cae61` in `115 s` (`@arcward/render:test:browser`: `181 passed | 1 skipped` of `182` files, `566 passed | 1 skipped` of `567` tests in `51.05s`)
- `env -u CI pnpm --filter @arcward/tool-bench test:browser` — `17 passed (17)` in `31.80s` across all 7 `apple · metal-3` visual reference views:
  - `ref-first-light`: `0.02% changed (14/57600 px, mean delta=0.18, apple · metal-3)`
  - `ref-from-the-ridge`: `1.24% changed (717/57600 px, mean delta=0.67, apple · metal-3)`
  - `ref-high-day`: `0.60% changed (347/57600 px, mean delta=3.39, apple · metal-3)`
  - `ref-into-the-ground`: `0.03% changed (19/57600 px, mean delta=3.50, apple · metal-3)`
  - `ref-into-the-star`: `0.17% changed (100/57600 px, mean delta=0.26, apple · metal-3)`
  - `ref-long-dusk`: `0.04% changed (23/57600 px, mean delta=0.18, apple · metal-3)`
  - `ref-under-the-plate`: `0.33% changed (189/57600 px, mean delta=0.94, apple · metal-3)`
- Final log commit check: `env -u CI pnpm check` re-run on exact PR head after committing this log update (`CHROMIUM=0`).
