# Log: Digging Raycast, Band Clipping & Anchor Normalisation WAT/WASM Kernel (#736)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`@render-trees`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-sim-digging-raycast-kernel`
- **Refs:** `#736`

## What Was Built

1. **Hand-written WAT/WASM Kernel (`packages/sim/src/digging/wasm/digging-kernel.wat` -> `2,776 bytes <= 4,096 B`):**
   - `0` external WASM imports (`WebAssembly.Module.imports(mod)` = `[]`), fixed 1-page static linear memory (`(memory (export "mem") 1 1)`, `65,536 B`, `0` `memory.grow`).
   - Exact IEEE-754 power-of-2 binary `$floorMod` matching `@arcward/core`'s `floorMod` + `normalisePos` (`0`-ULP `Object.is` parity across all 5 ring classes, `s < 0`, `ts0` wrap, `-0`, and `1e308`).
   - 4-term 21-bit Cody-Waite `pi/2` reduction (`|x| < 1e9`, large-angle TS fallback above) + fdlibm `kernel_sin` / `kernel_cos` for `viewDirection(yaw, pitch)` (`<= 1 ULP`).
   - Zero-allocation scalar entry points: `prepareDigRay`, `resolveDigAnchors`, `resolveDigMiss`, `viewDirection`, `bandRaySpan`, `normalisePos`.
   - Static-arena (`1024..64511`) chunked batch entry points (`DIG_WASM_BATCH_MAX = 512`): `prepareDigRayBatch`, `normalisePosBatch`.

2. **Synchronous Runtime & Pure-TS Fallback (`packages/sim/src/digging/wasm/runtime.ts`, `build.ts`, `bytes.ts`):**
   - `B64_LUT` pure-JS base64 decoder (`atob`-free) + synchronous `new WebAssembly.Module` / `new WebAssembly.Instance(mod, {})`.
   - Automatic pure-TS fallback when `WebAssembly === undefined`, compilation fails, or `|angle| >= 1e9`, plus `setDiggingWasmForceFallbackForTest` & `resetDiggingWasmRuntimeForTest` hooks.

3. **Minimal Wiring (`packages/sim/src/digging/raycast.ts`):**
   - Retained `digRaycastViewTs` cleanly as reference / fallback implementation.
   - Wired `digRaycastView` to call `prepareDigRayWasm`, `resolveDigMissWasm`, and `resolveDigAnchorsWasm`, eliminating intermediate object/tuple allocations on ray preparation and anchor normalisation while keeping `0` edits to `packages/core`, `index.ts`, `public.ts`, lockfile, or workflows.

## Measurements & Verification

- `node packages/sim/src/digging/wasm/build.ts --check`: `digging-kernel.wasm` = **`2,776 bytes` (`<= 4,096 B`)**, matches `.wat` and `bytes.ts`.
- **Parity (`packages/sim/src/digging/wasm/wasm.test.ts`):**
  - `0`-ULP (`Object.is`) on `normalisePos` / `normalisePosBatch` across all 5 ring classes (`small`, `tuned`, `bishop`, `orbital`, `great`), seam wrap (`ts0 = tiles - 1` -> `0`), `-0`, `s = -1e-15`, `s = -70`, and `ts0 = 1e308`.
  - `< 1e-14` (`dx, dy, dz`) and `< 1e-12` (`pos`, `digAnchor`, `placeAnchor`) parity between `digRaycastView` (WASM) and `digRaycastViewTs` (pure TS) across ground hits, carved volume pits, rim clipping, `ts0 = 0` seams, `2e9` large-angle fallback, `NaN`/`Infinity`/`-0`, `1,037`-ray chunked batches (`> 512`), `atob === undefined`, and `WebAssembly === undefined` cold-boot fallback.
- **Benchmarks (`@arcward/perfkit` `measureBudget`, Rule-9 `10x` `normalisedMs` caps, `0` raw `performance.now()`, `0` speedup-ratio assertions):**
  - `prepareDigRayBatch(512)`: `wasm = 0.0555 ms` vs `ts = 0.0675 ms` (`1.22x` speedup; budget `0.15 ms`, CI `10x` cap `1.5 ms`).
  - `normalisePosBatch(512)`: `wasm = 0.0094 ms` vs `ts = 0.0185 ms` (`1.97x` speedup; budget `0.05 ms`, CI `10x` cap `0.5 ms`).
- **Suites PASS:**
  - `biome check` across `packages/sim/src/digging/wasm/`, `raycast.ts`, log (`0` errors)
  - `pnpm --filter @arcward/sim exec tsc --noEmit -p tsconfig.json` (`0` errors)
  - `CI=1 pnpm --filter @arcward/sim exec vitest run --project node src/digging/`: `2/2` files, `26/26` tests passed
  - `CI=1 pnpm --filter @arcward/sim exec vitest run --project node`: `59` passed | `1` skipped (pre-existing `src/water/capture.test.ts`), `484` passed | `1` skipped
  - `node tools/check/src/cli.ts`: all repo checks passed
  - `pnpm --filter @arcward/web build`: `1,457` modules built cleanly in `875 ms`
