# 2026-12-09 — WAT/WASM Sky-Trails Packing Kernel (`perf-wasm-render-sky-trails-kernel`, Refs #736)

- **Agent / Model:** `worldgen-terrain` (`[antigravity gemini-pro-next]`)
- **Branch:** `antigravity/perf-wasm-render-sky-trails-kernel`
- **Scope (`owns`):**
  - `packages/render/src/sky-trails/wasm/{trails-kernel.wat,trails-kernel.wasm,build.ts,bytes.ts,runtime.ts,wasm.test.ts}`
  - Minimal wiring in `packages/render/src/sky-trails/trails.ts`
  - `docs/log/2026-12-09-perf-wasm-render-sky-trails-kernel.md`
  - Zero edits to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or workflows.

## What was built

1. **Hand-written zero-import WAT kernel (`packages/render/src/sky-trails/wasm/trails-kernel.wat` -> `trails-kernel.wasm`):**
   - Compiles via `wat2wasm` (`node packages/render/src/sky-trails/wasm/build.ts`) to **`1,994 bytes <= 4,096 B`** with **`0` WASM imports** (`WebAssembly.Module.imports(mod).length === 0`) and fixed 1-page (`65,536 B`) static linear memory (`(memory (export "mem") 1 1)`, zero `memory.grow`).
   - Implements bit-exact IEEE-754 `$fmod` (fast paths for `|a| < |b|`, `|a| == |b|`, and Sterbenz-exact `|b| < |a| < 2|b|`, plus exact 53-bit `i64` binary long-division fallback for arbitrary multi-wraps and non-power-of-two circumferences) and `$deltaPosSPrecomp` / exported `deltaPosS` matching `@arcward/core` `deltaPosS` bit-for-bit (`Object.is`).
   - Implements `packTrailChunk` (with branchless `f64.max` finite validation, exact early cross-ring `du^2 <= maxRangeSq` short-circuit, ring-seam wrap `deltaPosS`, 220 km range culling, tangent normalization, width/curve/intensity/phase clamping, and 48-byte `f32` GPU storage packing) and `packTrailUniforms` (12-float uniform block packing with `reducedMotion` shimmer freeze and `-0`/`NaN`/`±Infinity` parity).
2. **Synchronous `atob`-free runtime bridge (`packages/render/src/sky-trails/wasm/runtime.ts`):**
   - Uses a zero-initialized `Uint8Array(128)` `B64_LUT` pure-JS Base64 decoder (no `atob` / `Buffer` dependency at runtime).
   - Compiles synchronously on first use (`new WebAssembly.Module`) and automatically falls back to pure TypeScript when `WebAssembly === undefined`, in restricted CSP/`workerd` runtimes where `WebAssembly.Module` throws, or when forced via `setSkyTrailsWasmFallbackForTest(true)`.
   - Adaptive chunking (`64 -> 256 -> 512` nodes) for `packSkyTrailsIntoWasm` and 512-node chunking for `packSkyTrailsFlatWasm` handle arbitrarily large node lists inside fixed 64 KiB static memory with zero per-call heap allocations.
3. **Minimal wiring (`packages/render/src/sky-trails/trails.ts`):**
   - `packSkyTrailsInto` dispatches to `packSkyTrailsIntoWasm` after the top-level empty/circumference guard and falls back cleanly to the original pure-TS loop whenever `packSkyTrailsIntoWasm` returns `-1`.

## Verification & Measurements

All measurements taken via `@arcward/perfkit` `measureBudget` (`rounds: 9, warmups: 3, pauseMs: 0`) on Apple Silicon Node (zero raw `performance.now()` in `*.test.ts`, Rule-9 `10x` upper-bound `normalisedMs` caps, zero relative ratio assertions):

| Workload (`64 x 512` Arch sky-traffic nodes) | Median `ms` | Per call (`us`) | `normalisedMs` | Rule-9 10x Cap |
| --- | ---: | ---: | ---: | ---: |
| `packSkyTrailsInto` (WASM) | `0.411 ms` | `6.42 us` | `0.411 ms` | `< 30 ms` (real budget `<= 3.0 ms`) |
| `packSkyTrailsFlatWasm` (WASM flat batch) | `0.215 ms` | `3.36 us` | `0.215 ms` | `< 15 ms` (real budget `<= 1.5 ms`) |
| `packSkyTrailsInto` (Pure TS fallback) | `0.814 ms` | `12.72 us` | `0.814 ms` | `< 50 ms` |

- **Speedup vs Pure TS:** `1.98x` on JS-object `packSkyTrailsInto` (`0.411 ms` vs `0.814 ms`), `3.79x` on flat typed-array `packSkyTrailsFlatWasm` (`0.215 ms` vs `0.814 ms`).
- **Parity:** `0` bit differences (`Uint32Array` bitwise equality on all `uniforms` & `storage` floats, `Object.is` equality on `deltaPosS`) across cylinder (`262,144 m`), orbital (`debugRing`), non-power-of-two (`25,132,741.23 m`, `1,000,000 m`), and Great Ringworld (`942,477,796,076 m`) presets, wrap seams, multi-wraps, `-0`, `NaN`, `±Infinity`, `1,200`-node multi-chunk saturation, undersized buffers, and `200` randomized fuzz scenarios.
- **Checks run:**
  - `node packages/render/src/sky-trails/wasm/build.ts --check` (`1,994 B <= 4,096 B`, `0` imports)
  - `pnpm exec biome check packages/render/src/sky-trails/`
  - `pnpm --filter @arcward/render exec tsc --noEmit`
  - `pnpm --filter @arcward/render exec vitest run --project node src/sky-trails/` (`2/2` files, `10/10` tests PASS)
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web build`
