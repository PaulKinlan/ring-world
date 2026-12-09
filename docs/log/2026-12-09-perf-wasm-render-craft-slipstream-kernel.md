# 2026-12-09 — WAT/WASM Craft-Slipstream Packing Kernel (`perf-wasm-render-craft-slipstream-kernel`, Refs #736)

- **Agent / Model:** `worldgen-terrain` (`[antigravity gemini-pro-next]`)
- **Branch:** `antigravity/perf-wasm-render-craft-slipstream-kernel`
- **Scope (`owns`):**
  - `packages/render/src/craft-slipstream/wasm/{slipstream-kernel.wat,slipstream-kernel.wasm,build.ts,bytes.ts,runtime.ts,wasm.test.ts}`
  - Minimal wiring in `packages/render/src/craft-slipstream/slipstream.ts`
  - `docs/log/2026-12-09-perf-wasm-render-craft-slipstream-kernel.md`
  - Zero edits to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or workflows.

## What was built

1. **Hand-written zero-import WAT kernel (`packages/render/src/craft-slipstream/wasm/slipstream-kernel.wat` -> `slipstream-kernel.wasm`):**
   - Compiles via `wat2wasm` (`node packages/render/src/craft-slipstream/wasm/build.ts`) to **`3,261 bytes <= 4,096 B`** with **`0` WASM imports** (`WebAssembly.Module.imports(mod).length === 0`) and fixed 1-page (`65,536 B`) static linear memory (`(memory (export "mem") 1 1)`, zero `memory.grow`).
   - Implements bit-exact IEEE-754 `$fmod` and `$deltaPosSPrecomp`/`deltaPosS` matching `@arcward/core` `deltaPosS` (`Object.is`), pure-WAT 1-ULP fdlibm `$sin` (2-word Cody-Waite `PIO2` reduction with `nHi/nLo` split up to `|x| <= 2^31` + `$ksin`/`$kcos`), exact `sincSafe` + `cylinderCamRelPos` (eliminating per-node JS `[x, y, z]` tuple allocations), overflow/underflow-safe `$hypot3` (with fast division-free normal-range path `[1e-100, 1e100]`), `packSlipstreamChunk` (with exact early `|du| <= 4500` & `intensity > 0.02` short-circuits, first-node `rollRad` capture at `uniformOut[11]`, and 32-byte `f32` GPU storage packing), and `packSlipstreamUniforms`.
2. **Synchronous `atob`-free runtime bridge (`packages/render/src/craft-slipstream/wasm/runtime.ts`):**
   - Zero-initialized `Uint8Array(128)` `B64_LUT` pure-JS Base64 decoder (no `atob` / `Buffer` at runtime).
   - Synchronous lazy compilation (`new WebAssembly.Module`) with automatic pure-TS fallback when `WebAssembly === undefined`, when `WebAssembly.Module` throws (`workerd`/CSP), or when forced via `setCraftSlipstreamWasmFallbackForTest(true)`.
   - Adaptive chunking (`64 -> 256 -> 512` nodes) for `packCraftSlipstreamIntoWasm` and `512`-node chunking for `packCraftSlipstreamFlatWasm` inside fixed 64 KiB static memory with zero per-call heap allocations.
3. **Minimal wiring (`packages/render/src/craft-slipstream/slipstream.ts`):**
   - Dispatches `packCraftSlipstreamInto` to `packCraftSlipstreamIntoWasm` right after the top-level `invalid`/`stationary`/`vacuum`/`empty` guards, preserving exact sentinel/unmodified-buffer semantics when `count === 0` and falling back seamlessly to the original pure-TS loop when WASM returns `-1`.

## Verification & Measurements

All measurements taken via `@arcward/perfkit` `measureBudget` (`rounds: 9, warmups: 3, pauseMs: 0`) on Apple Silicon Node (zero raw `performance.now()` in `*.test.ts`, Rule-9 `10x` upper-bound `normalisedMs` caps, zero relative ratio assertions):

| Workload (`64 x 512` O'Neill cylinder `262,144 m` slipstream nodes) | Median `ms` | Per call (`us`) | `normalisedMs` | Rule-9 10x Cap |
| --- | ---: | ---: | ---: | ---: |
| `packCraftSlipstreamInto` (WASM) | `0.984 ms` | `15.37 us` | `0.984 ms` | `< 30 ms` (real budget `<= 3.0 ms`) |
| `packCraftSlipstreamFlatWasm` (WASM flat batch) | `0.747 ms` | `11.67 us` | `0.747 ms` | `< 15 ms` (real budget `<= 1.5 ms`) |
| `packCraftSlipstreamInto` (Pure TS fallback) | `1.738 ms` | `27.15 us` | `1.738 ms` | `< 80 ms` |

- **Speedup vs Pure TS:** `1.77x` on JS-object `packCraftSlipstreamInto` (`0.984 ms` vs `1.738 ms`), `2.33x` on flat typed-array `packCraftSlipstreamFlatWasm` (`0.747 ms` vs `1.738 ms`).
- **Parity:** `0` bit differences (`Uint32Array` bitwise equality on all `uniformOut` & `storageOut` floats, `Object.is` equality on `deltaPosS`, `<= 1e-12` relative accuracy on `cylinderCamRelPos` + `Math.hypot` up to `|theta| = 2e6`) across tight drum (`16,384 m`), O'Neill cylinder (`262,144 m`), orbital (`debugRing`), and Great Ringworld (`942,477,796,076 m`) presets, wrap seams, all craft tiers, vacuum/boost/star-tint/sentinel guards, `-0`, `NaN`/`±Infinity`, `1,200`-node multi-chunk saturation, and `200` randomized fuzz trials.
- **Checks run:**
  - `node packages/render/src/craft-slipstream/wasm/build.ts --check` (`3,261 B <= 4,096 B`, `0` imports)
  - `pnpm exec biome check packages/render/src/craft-slipstream/`
  - `pnpm --filter @arcward/render exec tsc --noEmit`
  - `pnpm --filter @arcward/render exec vitest run --project node src/craft-slipstream/` (`2/2` files, `9/9` tests PASS)
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web build`
