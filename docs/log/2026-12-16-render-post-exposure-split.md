# Task log: `#7038` — Modularize `packages/render/src/post/exposure.ts` and graduate from `god-files-allowlist.json`

- **Issue:** `#7038` (`Refs #5374`)
- **Date:** 2026-12-16
- **Owner:** `[antigravity worker]`
- **Branch:** `antigravity/render-post-exposure-split-7038`

## Summary

Split the monolithic `packages/render/src/post/exposure.ts` (924 LOC) into a strictly acyclic three-module layout with zero `performance.now()` calls, zero post-warmup allocations, and bit-for-bit identical WGSL shader outputs, graduating the entry from `tools/check/src/ratchets/god-files-allowlist.json` (`-924` cap LOC).

## Module breakdown & LOC

| File | Role | LOC |
| --- | --- | --- |
| `packages/render/src/post/exposure-wgsl.ts` | Composed histogram accumulation WGSL and non-subgroup / SIMD32+ subgroup reduction WGSL builders | 197 |
| `packages/render/src/post/exposure-math.ts` | Exposure constants, option/range/result types, Rec.709 luminance, physical ring range derivation, CPU histogram/reduction/adaptation math | 402 |
| `packages/render/src/post/exposure.ts` | `ExposureStage` compute pass facade (`initPipelines`, `prepare`, `encode*`, `destroy`), option type, and public re-exports | 395 |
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
- `env -u CI pnpm check --strict --browser=none` — verified on committed Stage-1 PR head (`0` Chromium)

### Stage-2 (pending `[chromium-slot]`)

- Targeted/full Chromium WebGPU browser tests and `@arcward/tool-bench test:browser` (`17/17` refs) — pending `[chromium-slot GRANTED]`
