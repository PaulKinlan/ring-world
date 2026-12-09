# 2026-12-09 — WAT/WASM Habitat-Lights Placement Kernel (`perf-wasm-render-habitat-lights-kernel`, Refs #736)

- **Agent / Model:** `worldgen-terrain` (`[antigravity gemini-pro-next]`)
- **Branch:** `antigravity/perf-wasm-render-habitat-lights-kernel`
- **Scope (`owns`):**
  - `packages/render/src/habitat-lights/wasm/{lights-kernel.wat,lights-kernel.wasm,build.ts,bytes.ts,runtime.ts,wasm.test.ts}`
  - Minimal wiring in `packages/render/src/habitat-lights/placement.ts`
  - `docs/log/2026-12-09-perf-wasm-render-habitat-lights-kernel.md`
  - Zero edits to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or workflows.

## What was built

1. **Hand-written zero-import WAT kernel (`packages/render/src/habitat-lights/wasm/lights-kernel.wat` -> `lights-kernel.wasm`):**
   - Compiles via `wat2wasm` (`node packages/render/src/habitat-lights/wasm/build.ts`) to **`4,068 bytes <= 4,096 B`** with **`0` WASM imports** (`WebAssembly.Module.imports(mod).length === 0`) and fixed 1-page (`65,536 B`) static linear memory (`(memory (export "mem") 1 1)`, zero `memory.grow`).
   - Uses a compact static memory layout (`PALETTES_PTR` 96 B exact IEEE-754 f64 `LAMP_PALETTES`, `STATE_PTR` 32 B resume cursor, `CFG_PTR` 144 B frame config block, `OUT_INSTANCES_PTR` 16 KiB = `512 x 32 B`, `CLUSTERS_PTR` 12 KiB = `256 x 48 B`, `LAMPS_PTR` 1 KiB = `16 x 64 B`, `LAMP_HEIGHTS_PTR` 128 B).
   - Implements bit-exact 32-bit avalanche hashing (`$hashU32`, `$cellMix`/`$cellHash`, `hashLightCell`), safe `$toI32`, bit-exact IEEE-754 `$fmod`/`$floorMod`, `$deltaAlong`, exact O'Neill Option B `$isOneillWindowStrip` / `isExcludedWindowStrip`, unified `<= 1 ULP` `$trig` (`sin`/`cos`), `$smoothstep` / `computeNightLightGain`, and a 3-stage zero-import pipeline (`scanCandidateClusters` with compact-ring even dedup + resumable chunk cursor, `expandClusterLamps`, `packClusterLamps`) plus single-call `packUniformHeight`.
2. **Synchronous `atob`-free runtime bridge (`packages/render/src/habitat-lights/wasm/runtime.ts`):**
   - Zero-initialized `Uint8Array(128)` `B64_LUT` pure-JS Base64 decoder (no `atob`/`Buffer` at runtime).
   - Synchronous lazy compilation (`new WebAssembly.Module`) with automatic pure-TS fallback when `WebAssembly === undefined`, when `WebAssembly.Module` throws (`workerd`/CSP), or when forced via `setHabitatLightsWasmFallbackForTest(true)`.
   - Zero per-call heap allocations in `packHabitatLightsIntoWasm`, static-memory output flushing for `maxVisible > 512`, and remaining-capacity batching so arbitrary JS `groundSampler` callbacks are never invoked past `maxVisible` saturation.
3. **Minimal wiring (`packages/render/src/habitat-lights/placement.ts`):**
   - `packHabitatLightsInto` dispatches to `packHabitatLightsIntoWasm` after the top-level validity guard and falls back cleanly to the original pure-TS loop whenever `packHabitatLightsIntoWasm` returns `-1`.

## Verification & Measurements

All measurements taken via `@arcward/perfkit` `measureBudget` (`rounds: 9, warmups: 3, pauseMs: 0`) on Apple Silicon Node (zero raw `performance.now()` in `*.test.ts`, Rule-9 `10x` upper-bound `normalisedMs` caps, zero relative ratio assertions, zero unconditional `wat2wasm` spawns in tests):

| Workload (`16x` frames at `8 km` draw distance on `debugRing`) | Median `ms` | Per frame (`us`) | `normalisedMs` | Rule-9 10x Cap |
| --- | ---: | ---: | ---: | ---: |
| `packHabitatLightsInto` + `syntheticHeightAt` (WASM) | `0.488 ms` | `30.5 us` | `0.488 ms` | `< 40 ms` (real budget `<= 4.0 ms`) |
| `packHabitatLightsInto` + `syntheticHeightAt` (Pure TS) | `1.009 ms` | `63.1 us` | `1.009 ms` | — |
| `packHabitatLightsInto` + flat callback (WASM) | `0.219 ms` | `13.7 us` | `0.219 ms` | `< 20 ms` (real budget `<= 2.0 ms`) |
| `packHabitatLightsUniformHeightWasm` (WASM zero-cb) | `0.175 ms` | `10.9 us` | `0.175 ms` | `< 15 ms` (real budget `<= 1.5 ms`) |
| `packHabitatLightsInto` + flat callback (Pure TS) | `1.154 ms` | `72.1 us` | `1.154 ms` | `< 40 ms` |

- **Speedup vs Pure TS:** `2.07x` with real `syntheticHeightAt` (`0.488 ms` vs `1.009 ms`), `5.27x` with JS flat callback (`0.219 ms` vs `1.154 ms`), `6.59x` with single-call `packHabitatLightsUniformHeightWasm` (`0.175 ms` vs `1.154 ms`).
- **Parity:** `0` bit differences (`Uint32Array` bitwise Float32 equality on all packed instances, exact `groundSampler` call count parity, exact scalar parity on `hashLightCell`, `computeNightLightGain`, `isExcludedWindowStrip`) across orbital rings, Great Ringworld seams (`942,477,796,076 m`), full-circumference O'Neill Option B window-strip sweeps (`bands = 6`, `bands = 4`, odd `bands = 3`), compact even/odd cylinder dedup (`10,752 m`, `11,648 m`, `640 m`), all 3 cluster archetypes (including `NaN`-slope fallthrough), `-0`, `NaN`/`±Infinity`, and `> 512` (`700`) flushed scratch buffers.
- **Checks run:**
  - `node packages/render/src/habitat-lights/wasm/build.ts --check` (`4,068 B <= 4,096 B`, `0` imports)
  - `pnpm exec biome check packages/render/src/habitat-lights/`
  - `pnpm --filter @arcward/render exec tsc --noEmit`
  - `pnpm --filter @arcward/render exec vitest run --project node src/habitat-lights/` (`2/2` files, `11/11` tests PASS)
  - `node tools/check/src/cli.ts`
  - `pnpm --filter @arcward/web build`
