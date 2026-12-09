# Session Log: Waterfalls Batch Culling & Ribbon Mesh Zero-Import WAT/WASM Kernel (#736)

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Branch:** `antigravity/perf-render-waterfalls-mesh-wasm` (`Refs #736`)
- **Scope:** `packages/render/src/waterfalls/{cull.ts,ribbon.ts,wasm/}` (`waterfalls-kernel.wat`, `waterfalls-kernel.wasm`, `build.ts`, `bytes.ts`, `index.ts`, `waterfalls.test.ts`); `0` edits to `pass.browser.test.ts`, `packages/render/src/index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`.

## Profiling Summary (`packages/render/src/waterfalls/`)

Existing `wasm/mist-kernel.wat` (`2,494 B`, `wasm.ts`) already accelerated `fillMistBillboardsInto` (`0.0264 ms -> 0.0185 ms`), while `fillMistVolumesInto` takes `0.0009 ms` (capped at `MAX_HERO_MIST_VOLUMES = 8`). Profiling the remaining pure-TS hot paths showed:
1. **`cullWaterfallsInto` (`cull.ts`, per-frame in `WaterfallsPass.encode`):** `0.0478 ms` per `512` features (evaluates `deltaAlong`, cylinder transform `sincSafe`, 3D `hypot`, sphere-cone frustum trig, projected pixel bounds, and smooth fades across every feature).
2. **`buildRibbonMesh` (`ribbon.ts`):** `0.0039 ms` (`10x28`) and `0.1195 ms` (`64x144`) building `[uNorm, vNorm, edgeTaper, crestMask]` (`exp(-...)` + `u^4`) vertices and `Uint16Array` quad indices.

## Implementation

1. **`packages/render/src/waterfalls/wasm/waterfalls-kernel.wat` -> `waterfalls-kernel.wasm` (`3,192 B <= 4,096 B`, zero imports):**
   - Exports `mem` (`2` pages = `131,072 B`), `cullWaterfalls`, and `buildRibbonMeshChunk`.
   - `cullWaterfalls`: processes chunks of up to `256` features with hoisted per-frame camera forward vector + half-angle `cos(alpha) * sqrt(1 - s^2) - sin(alpha) * s` sphere-cone check, overflow-safe 2D/3D `hypot`, finite bounds guards (`f64.abs < inf`), `$sinc_safe` polynomial + 3-term Cody-Waite `sin`, fast wrapped `deltaAlong` with clean per-item `-1` sentinel fallback to TS `evaluateWaterfallVisibility` on unwrapped extreme `ts0` inputs (`>= tiles`).
   - `buildRibbonMeshChunk`: emits arbitrary-sized meshes (up to uint16 `65,535` vertex limit) in bounded `<= 3,072`-vertex / `<= 20,352`-index chunks using non-trapping `i64.trunc_sat_f64_s` and `$exp_neg`.
2. **`packages/render/src/waterfalls/wasm/index.ts` & `build.ts` / `bytes.ts`:**
   - Updated `build.ts` to validate and compile both `mist-kernel.wat` (`2,494 B`) and `waterfalls-kernel.wat` (`3,192 B`) into `bytes.ts` (`build.ts --check` verified).
   - Implemented `B64_LUT` (`atob`-free) base64 decoder and `typeof WebAssembly !== 'object'` / `Module`-throw TS fallback in `wasm/index.ts`, with zero per-frame allocations (`TypedArray` views allocated once on instantiation).
3. **`packages/render/src/waterfalls/{cull,ribbon}.ts` & `wasm/waterfalls.test.ts`:**
   - Wired `cullWaterfallsInto` -> `tryCullFeaturesWasm` (+ `cullWaterfallsIntoTs` fallback/reference) and `buildRibbonMesh` -> `tryBuildRibbonMeshWasm` (+ `buildRibbonMeshTs` fallback/reference).
   - Added `wasm/waterfalls.test.ts` verifying `<= 4,096 B` zero-import binary, `.wasm === bytes.ts`, conditional `build.ts --check`, `atob = undefined`, `WebAssembly = undefined` and `Module` error fallbacks, multi-chunk `63,511`-vertex mesh parity, `> 256`-feature / multi-ring / unwrapped-`ts0` / NaN / invalid-camera culling parity, and constant Rule-9 `10x` `measureBudget` limits (`0` raw `performance.now()`).

## Measured Speedup (Node v25.3.0, Post-Final-Edit)

| Workload | Pure TS (`ms`) | WASM (`ms`) | Speedup |
| --- | ---: | ---: | ---: |
| `cullWaterfallsInto` (`512` features, `cap = 128`) | `0.0478` | `0.0247` | **`1.94x`** |
| `buildRibbonMesh` (`10x28` default) | `0.0039` | `0.0018` | **`2.21x`** |
| `buildRibbonMesh` (`64x144`) | `0.1195` | `0.0368` | **`3.25x`** |

## Verification (Post-Final-Edit)

- `node packages/render/src/waterfalls/wasm/build.ts --check`: `mist-kernel.wasm` (`2,494 B <= 4,096`), `waterfalls-kernel.wasm` (`3,192 B <= 4,096`), PASS
- `pnpm exec biome check packages/render/src/waterfalls`: `20` files checked, `0` errors
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node`: `151/151` files, `972/972` tests PASS (`5.79s`)
- `pnpm exec turbo run typecheck lint --affected`: `44/44` PASS (`2.083s`)
- `pnpm --filter @arcward/web run build`: PASS (`811ms`)
