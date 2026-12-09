# 2026-12-09 — `perf(render/meteor-shower)` WAT/WASM streak filter & GPU pack kernel (`#7400`)

Tool / model: Antigravity (`light`)
Branch: `antigravity/perf-wasm-render-meteor-shower-kernel` (from `origin/main` `6a10507c`)
Refs: `#736`

## Summary

Added a self-contained, zero-import hand-written WAT/WASM kernel (`meteors-kernel.wat` / `meteors-kernel.wasm`) under `packages/render/src/meteor-shower/wasm/` and wired it into `packages/render/src/meteor-shower/meteors.ts`, accelerating upper-atmosphere meteoroid streak filtering, `s = 0` seam wrapping, direction normalization, and GPU uniform/storage packing with zero heap allocations and automatic pure-TS fallback.

## Changes Made

1. **`packages/render/src/meteor-shower/wasm/meteors-kernel.wat`, `meteors-kernel.wasm`, `build.ts`, `bytes.ts`**
   - Hand-written WAT module (`1,474 bytes <= 4,096 B`), **`0` WASM imports** (enforced in `build.ts`), and fixed static 1-page linear memory (`(memory (export "mem") 1 1)` = `64 KiB`, `0` `memory.grow`).
   - Implemented exact exponent-scaled IEEE 754 `$fmod`, `$deltaPosS`, `-0`-stripping `$clampFinite`, and exported `packMeteorsChunk` (up to `512` candidates/chunk, capped at `16` packed streaks), `writeMeteorUniforms`, and 1-call `packMeteorsSinglePass`.

2. **`packages/render/src/meteor-shower/wasm/runtime.ts` & `packages/render/src/meteor-shower/meteors.ts`**
   - `runtime.ts`: Pure-JS `B64_LUT` `atob`-free decoder (`decodeMeteorsWasmB64`), `getMeteorsWasmRuntime`/`isMeteorsWasmActive`/`setForceMeteorsTsFallback`, static typed views, and zero-allocation SOA batch API `packMeteorShowerSoa` (+ pure-TS reference `packMeteorShowerSoaTs`).
   - `meteors.ts`: Wired `packMeteorShowerInto` via `packMeteorShowerWasm` (1-call `packMeteorsSinglePass` for `<= 16` nodes, `16` + `512`-node chunking for larger lists) with automatic pure-TS fallback when `!rt`.

3. **`packages/render/src/meteor-shower/wasm/wasm.test.ts`**
   - Verified binary size (`1,474 B <= 4,096 B`), `0` imports, static 1-page memory (`65,536 B`), `build.ts --check`, `globalThis.atob = undefined` decoding, and `globalThis.WebAssembly = undefined` cold-start pure-TS fallback.
   - Verified `0`-ULP (`Object.is`) bit-exact parity vs pure TS across `presets.{small,great}`, `cylinderPresets.{islandThree,islandThreeBanded}`, `s = 0` seam wraps, vacuum/bright-noon/empty/out-of-range skip reasons, degenerate `len2 <= 1e-8`, `> 512`-candidate multi-chunk inputs, `-0`/`NaN`/`Infinity`, all 3 ion palettes, `reducedMotion`, and `512`-candidate `packMeteorShowerSoa`.
   - Verified `@arcward/perfkit` `measureBudget` (`0` raw `performance.now()`, `0` relative ratio assertions, Rule-9 `<= 10x` `normalisedMs` caps):
     - `pack400x16` (`400x` `packMeteorShowerInto` on `16` streaks): WASM `0.297 ms` vs TS `0.333 ms` (`1.12x` speedup).
     - `soa200x512` (`200x` `packMeteorShowerSoa` culling `512` candidates): WASM `0.758 ms` vs TS `3.636 ms` (`4.80x` speedup, `runner=1.19`).
