# Session log — Atmosphere-HiFi SIMD WAT/WASM LUT Kernel

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Date:** 2026-12-09
- **Refs:** `#736`
- **Branch:** `antigravity/perf-render-atmosphere-hifi-luts-wasm`

## What Was Audited

Profiled the newly unlocked `origin/main` targets (`#5632`):
- `packages/render/src/fauna/` and `packages/render/src/building/` already have `wasm/` modules.
- `packages/render/src/atmosphere-hifi/luts.ts` runs pure-TS nested ray-march loops (`buildTransmittanceLutCpu`, `buildMultiScatterLutCpu`, `buildSkyViewLutCpu`) allocating millions of short-lived JS objects/tuples (`~105 ms` combined at full `128x32` + `32x32` + `192x96` resolution).

## What Was Changed

- `packages/render/src/atmosphere-hifi/wasm/luts-kernel.wat`:
  - **`3,955 B`** (`<= 4,096 B`) zero-import WebAssembly 2.0 `v128` (`f32x4`) SIMD hand-written WAT kernel with 6 initial linear memory pages (`393,216 B`, dynamically grown if oversized grids are passed).
  - Implements 4-lane `$exp4` (Cody-Waite `ln(2)` split + degree-6 polynomial + underflow mask), column-hoisted `$bakeCol1D` + register-returning `$sample1D`, `$densities4` (`rayD`, `mieD` via 1 SIMD `$exp4` + `ozD`), scalar-sum `buildTransmittanceLut`, and register-resident SIMD `buildMultiScatterLut` & `buildSkyViewLut`.
- `packages/render/src/atmosphere-hifi/wasm/build.ts` & `bytes.ts`:
  - Compiles `.wat` -> `.wasm` with `<= 4,096 B` cap + `WebAssembly.validate`, emits `bytes.ts`, and supports `--check`.
- `packages/render/src/atmosphere-hifi/wasm/index.ts`:
  - Pure-JS `B64_LUT` decoder (`atob`-free), lazy synchronous instantiation cache, `WebAssembly === undefined` / non-SIMD / CSP `Module`-throw TS fallback, dynamic 16-byte aligned memory packing.
- `packages/render/src/atmosphere-hifi/luts.ts`:
  - Exports `buildTransmittanceLutCpuTs`, `buildMultiScatterLutCpuTs`, `buildSkyViewLutCpuTs` reference implementations and routes `buildTransmittanceLutCpu`, `buildMultiScatterLutCpu`, and `buildSkyViewLutCpu` through WASM when available.
- `packages/render/src/atmosphere-hifi/wasm.test.ts`:
  - Verifies `<= 4,096 B`, zero imports, byte-exact `.wasm === bytes.ts`, conditional `build.ts --check`, `atob = undefined`, `WebAssembly = undefined`, CSP `Module`-throw fallback, `<= 1e-5` parity across `'great'` and `'orbital'` presets + vacuum/above-atmosphere/NaN/zero-dim guards, and constant Rule-9 `10x` `measureBudget`.

## Benchmarks (Node, `origin/main` + `luts-kernel.wasm`)

| LUT Builder | TS Reference | WASM SIMD Kernel | Speedup | Max Diff |
| --- | --- | --- | --- | --- |
| `buildTransmittanceLutCpu` (`128x32x48`) | `3.063 ms` | `0.971 ms` | **`3.15x`** | `1.79e-7` |
| `buildMultiScatterLutCpu` (`32x32x64x20`) | `71.768 ms` | `23.346 ms` | **`3.07x`** | `2.98e-7` |
| `buildSkyViewLutCpu` (`192x96x24`) | `30.506 ms` | `9.569 ms` | **`3.19x`** | `5.96e-7` |

- `atmosphere-hifi/luts.test.ts`: `348 ms -> 85 ms` (`4.1x`); `atmosphere-hifi/skylight.test.ts`: `196 ms -> 43 ms` (`4.5x`).

## Verification

- `node packages/render/src/atmosphere-hifi/wasm/build.ts --check`
- `pnpm exec biome check packages/render/src/atmosphere-hifi`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/render exec vitest run --project node src/atmosphere-hifi/`
- `pnpm --filter @arcward/web run lint && pnpm --filter @arcward/web run typecheck && pnpm --filter @arcward/web run build`
