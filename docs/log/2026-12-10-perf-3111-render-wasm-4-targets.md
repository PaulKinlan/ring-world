# Session Log — Zero-Import WAT/WASM Placement Kernels for 4 Uncovered `@arcward/render` Targets (`#3111`)

- **Tool / Model:** Antigravity (`worldgen-terrain`)
- **Date:** 2026-12-10
- **Task:** `#3111` (swarm `#10710`)
- **Branch:** `antigravity/perf-3111-render-wasm-4-targets`

## What Was Done

Replaced the TypeScript hot paths in four uncovered `@arcward/render` placement/packing modules with zero-import, static-linear-memory WAT/WASM kernels (`<= 4,096 B` each, pure-JS `Int16Array` `B64_LUT` decode with `0` `atob`, deterministic pure-TS fallback when `WebAssembly` is unavailable, `0` edits to `pass.ts`, `*.wgsl`, `packages/render/src/index.ts`, `packages/core`, or `pnpm-lock.yaml`):

1. **`cloud-virga` (`packages/render/src/cloud-virga/`):**
   - Added `wasm/cloud-virga-kernel.wat`, `wasm/cloud-virga-kernel.wasm` (**`1,828` bytes**), `wasm/build.ts`, `wasm/bytes.ts`, `wasm/index.ts`, and `wasm/cloud-virga-wasm.test.ts`.
   - Wired `packages/render/src/cloud-virga/placement.ts` (`packCloudVirgaInto`, preserving `packCloudVirgaIntoTs` for `0`-ULP parity verification): runs the `0`-based grid search around the camera, deterministic PRNG/cosine/sine shaft generation, terrain/wall horizon clamping, and 12-float instance packing inside static 1-page WASM linear memory.
2. **`canyon-swifts` (`packages/render/src/canyon-swifts/`):**
   - Added `wasm/canyon-swifts-kernel.wat`, `wasm/canyon-swifts-kernel.wasm` (**`1,059` bytes**), `wasm/build.ts`, `wasm/bytes.ts`, `wasm/index.ts`, and `wasm/canyon-swifts-wasm.test.ts`.
   - Wired `packages/render/src/canyon-swifts/placement.ts` (`packCanyonSwiftsInto`, preserving `packCanyonSwiftsIntoTs`): caches scratch `SwiftSeed[]` arrays in WASM linear memory via a per-scratch `WeakMap<CanyonSwiftsScratch, SwiftWasmBacking>` keyed by `scratch.revision` (avoiding per-frame uploads and eliminating per-scratch aliasing), computes wrap-safe `s` offsets, O'Neill window-strip / cliff exclusions, sinusoidal banking/circling offsets, and packs 8-float instance tuples directly out of WASM.
3. **`valley-mist` (`packages/render/src/valley-mist/`):**
   - Added `wasm/valley-mist-kernel.wat`, `wasm/valley-mist-kernel.wasm` (**`2,345` bytes**), `wasm/build.ts`, `wasm/bytes.ts`, `wasm/index.ts`, and `wasm/valley-mist-wasm.test.ts`.
   - Wired `packages/render/src/valley-mist/model.ts` (`wrapValleyMistAbsS`, `computeValleyMistStrength`, `packValleyMistUniforms`, plus `*Ts` counterparts): implements exact IEEE-754 64-bit `$floor_mod` bit reduction matching JS `%` (`Object.is` / `0`-ULP exact even at `ts0 = 1e305`), deterministic sun/moon sky contrast and altitude haze ramps, WCAG alpha cap, and 12-float uniform packing.
4. **`noctilucent-clouds` (`packages/render/src/noctilucent-clouds/`):**
   - Added `wasm/noctilucent-clouds-kernel.wat`, `wasm/noctilucent-clouds-kernel.wasm` (**`2,502` bytes**), `wasm/build.ts`, `wasm/bytes.ts`, `wasm/index.ts`, and `wasm/noctilucent-clouds-wasm.test.ts`.
   - Wired `packages/render/src/noctilucent-clouds/model.ts` (`packNoctilucentCloudsInto`, preserving `packNoctilucentCloudsIntoTs`): offloads FOV trigonometry, range-reduced `$trig`/`$atan_pos`/`$asin` polynomials (`0`-ULP identical between JS and WAT with `< 1e-10` accuracy), frustum culling, deep-twilight bell prominence, moon-wash suppression, and 20-float uniform packing into 1-page static WASM linear memory.

## Measurements & Verification

### Kernel Sizes & Purity
- `packages/render/src/cloud-virga/wasm/cloud-virga-kernel.wasm`: **`1,828` bytes** (`<= 4,096 B`, `0` imports, `build.ts --check` PASS)
- `packages/render/src/canyon-swifts/wasm/canyon-swifts-kernel.wasm`: **`1,059` bytes** (`<= 4,096 B`, `0` imports, `build.ts --check` PASS)
- `packages/render/src/valley-mist/wasm/valley-mist-kernel.wasm`: **`2,345` bytes** (`<= 4,096 B`, `0` imports, `build.ts --check` PASS)
- `packages/render/src/noctilucent-clouds/wasm/noctilucent-clouds-kernel.wasm`: **`2,502` bytes** (`<= 4,096 B`, `0` imports, `build.ts --check` PASS)

### Parity & CPU Pack Timings (`vitest run --project node --repeats 10`, Rule-9 10x caps)
Across 10 repeated full runs of all 8 test files (`4` `pass.test.ts` + `4` `*-wasm.test.ts`, **`8/8` files, `40/40` tests PASS in `22.23 s`**):
- **`cloud-virga`:** `0`-ULP `Float32Array`/`Uint32Array` parity across multi-seed/cliff/O'Neill cases; `packCloudVirgaInto` normalised CPU `0.00027–0.00476 ms` WASM vs `0.00510–0.00691 ms` TS (`pass.test.ts`: `0.00083–0.00453 ms/frame`).
- **`canyon-swifts`:** `0`-ULP `Float32Array`/`Uint32Array` parity + `WeakMap` multi-scratch isolation; warm `packCanyonSwiftsInto` normalised CPU `0.00620–0.03817 ms` WASM vs `0.00454–0.02967 ms` TS (`pass.test.ts`: `0.0080–0.0384 ms norm`).
- **`valley-mist`:** `0`-ULP `Object.is` + `Float32Array`/`Uint32Array` parity including extreme `1e305` `ts0`; `packValleyMistUniforms` normalised CPU `0.001653–0.005458 ms` WASM vs `0.000500–0.004524 ms` TS (`pass.test.ts`: `135–248 ns/frame`).
- **`noctilucent-clouds`:** `0`-ULP `Float32Array`/`Uint32Array` parity across culled/visible/twilight/reduced-motion/moonlit frames; `packNoctilucentCloudsInto` normalised CPU `0.001792–0.022667 ms` WASM vs `0.000465–0.021709 ms` TS (`pass.test.ts`: `6/6` PASS).

### Commands Run
- `pnpm exec biome check --write` on all 20 touched/created `.ts` files: **PASS** (`No fixes applied` after clean formatting pass)
- `node --experimental-strip-types packages/render/src/{cloud-virga,canyon-swifts,valley-mist,noctilucent-clouds}/wasm/build.ts --check`: **4/4 PASS**
- `node --experimental-strip-types tools/check/src/cli.ts`: **17/17 repo checks PASS**
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 ...` (`8` test files): **`Test Files 8 passed (8)`, `Tests 40 passed (40)`, `22.23 s`**
