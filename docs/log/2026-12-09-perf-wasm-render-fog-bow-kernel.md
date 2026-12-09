# Session log: fog-bow uniform-pack WAT/WASM kernel (#736, #3111)

- **Tool / Model:** Antigravity (`[antigravity gemini-flash-next]`)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-wasm-render-fog-bow-kernel`
- **Issue / Task:** `#9208` Step 2 (`Refs #736, #3111`) — Paul #13 render uniform-pack WAT/WASM acceleration + `0`-ULP parity for `packages/render/src/fog-bow`

## Summary of Changes

1. **WAT/WASM kernel & build tooling (`packages/render/src/fog-bow/wasm/`):**
   - Authored `fog-bow-kernel.wat` (`3,362 B <= 4,096 B`), compiled with `wat2wasm` into `fog-bow-kernel.wasm` and base64-embedded into `bytes.ts` via `build.ts` (supports `--check`).
   - Zero WASM imports, static 1-page memory `(memory (export "mem") 1 1)` (`65,536 B`, `0` `memory.grow` ops).
   - Implements full 64-bit `f64` trig reduction (`$dtrig` / `$dsin` / `$dcos` / `$dtan` using fdlibm coefficients + 17-bit Payne-Hanek for large angles), 53-bit `$datan` / `$datan2` / `$dasin`, native `i64` `mixSeedPhase` SplitMix64 mixing, camera basis construction, anti-solar cone culling, elevation/altitude/visibility strength gating, reduced-motion time freeze (`animTimeS = 0`), and `24 x f32` uniform packing (`packFogBowUniforms() -> i32`).
   - Runtime (`wasm/index.ts`) uses pure-JS `Int16Array(128)` `B64_LUT` decoding (`0` `atob`/`Buffer` dependencies), lazy singleton `WebAssembly.Module`/`Instance` with preallocated `Float64Array`/`Int32Array`/`Float32Array` views (`0` per-frame heap allocations), and clean pure-TS fallback when `WebAssembly` is undefined or compilation throws.
2. **TS integration (`packages/render/src/fog-bow/model.ts`):**
   - Cached 64-bit `seedLo`/`seedHi` split once per `ring.seed` change on `FogBowScratch` (`cacheSeedValid`, `cacheSeed`, `cacheSeedLo`, `cacheSeedHi`) so hot-path `packFogBowInto` avoids per-frame `BigInt` allocations.
   - Wired `getFogBowWasmKernel()` inside `packFogBowInto` preserving every early-out, `FogBowPackResult` field, scratch mutation (`scratch.light`), and pure-TS fallback path.
   - Zero edits to `pass.ts`, `fog-bow.wgsl`, `packages/render/src/index.ts`, or `packages/core`.
3. **Tests (`packages/render/src/fog-bow/wasm.test.ts`):**
   - Verifies binary size (`<= 4,096 B`), `0` imports, static 1-page memory, `0` `memory.grow`, `atob`/`Buffer`-free decoder, and `build.ts --check` parity when `wat2wasm` is installed (`resolveWat2Wasm() !== null` guard).
   - Verifies degenerate input guards (`NaN`/`Infinity`/`0`), fallback when `WebAssembly` is `undefined` or `WebAssembly.Module` throws, `0`-ULP (`Uint32Array` + `Object.is`) parity against pure TS across active/gate/override/orbital-sun/`reducedMotion`/seed cases, multi-ring seed isolation, and Rule-9 `measureBudget` compliance.

## Measurements & Verification

- `node packages/render/src/fog-bow/wasm/build.ts --check`: `OK: fog-bow-kernel.wasm (3362 B <= 4096 B) and bytes.ts match fog-bow-kernel.wat`
- `pnpm --filter @arcward/render run typecheck`: PASS (`tsc --noEmit -p tsconfig.json`)
- `pnpm --filter @arcward/render exec vitest run --project node src/fog-bow/`: **`2/2` files, `12/12` tests PASS**:
  - `wasm.test.ts`: `wasm=1307.3 ns/frame (norm=0.00131 ms) vs ts=783.1 ns/frame (0.60x)` (real budget `< 0.05 ms/frame`; Rule-9 `10x` CI cap `0.5 ms/frame` — `~38x` under real budget, `0`-ULP parity)
  - `pass.test.ts`: `packFogBowInto normalised=1110.8 ns/frame (0.00111 ms)`
- `pnpm --filter @arcward/render exec vitest run --project node`: **`259/259` files, `1591/1591` tests PASS**
- `pnpm --filter @arcward/tool-check test`: **`10/10` files, `68/68` tests PASS**
- `pnpm --filter @arcward/web run build`: PASS (`built in 945ms`)
- `#8544` IP check on `packages/render/src/fog-bow`: clean (`0` hits)
