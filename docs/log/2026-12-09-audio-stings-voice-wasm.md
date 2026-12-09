# 2026-12-09 — StingVoice WAT/WASM DSP Kernel (`perf/audio/stings`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-audio-stings-voice-wasm` (from `origin/main@6857b38b`)
- **Refs:** `#1263`, `#1718`

## What Changed

Replaced `StingVoice`'s hot per-sample synthesis loop with a synchronous zero-import WebAssembly (`<= 4,096 B`) DSP kernel while preserving a mathematically identical flat-typed-array TypeScript fallback for environments without `WebAssembly` (including restricted `workerd` / test toggles) and keeping `AudioWorkletGlobalScope` compatibility (custom base64 decoder, zero `atob` / `Buffer` dependencies, zero runtime heap allocations inside `render()`).

### Owned Files Touched

- `packages/audio/src/stings/wasm/sting-kernel.wat` — Zero-import single-page (`65,536 B`, non-growing) WAT kernel exporting `mem` and `renderBlock(count, cat_gain, mono)` across `MAX_PARTIALS = 6` with octant-folded 8-term odd Taylor `$sin_f64`, range-reduced `$tanh_f64` (`<= 1e-10`), `$soft_limit`, `$flush_denormal`, raised-cosine attack, exponential release, shimmer modulation, and auto-deactivation (`amp < 1e-5`).
- `packages/audio/src/stings/wasm/build.ts` — Reproducible `wat2wasm` build & `--check` verifier enforcing `<= 4,096 B`, zero imports, and `bytes.ts` parity.
- `packages/audio/src/stings/wasm/sting-kernel.wasm` — Compiled kernel (`1,277 bytes <= 4,096 B`).
- `packages/audio/src/stings/wasm/bytes.ts` — Embedded base64 WASM payload (`STING_KERNEL_WASM_B64`).
- `packages/audio/src/stings/wasm/index.ts` — Lazy singleton `WebAssembly.Module` compiler, zero-import `WebAssembly.Instance` factory exposing fixed linear-memory typed-array views + pre-allocated `128`/`256`-frame quantum `Float32Array` slices, and `setStingWasmDisabledForTest` test toggle.
- `packages/audio/src/stings/voice.ts` — Flat `Int32Array(6)` / `Float64Array(6)` partial pools aliased directly onto WASM Page 0 when active (zero state copy between JS and WASM), zero-allocation chunked `render()` (`128`/`256`/`4096` fast paths + indexed fallback), pure-TS flat-array fallback, `usingWasm` getter, and direct single-call `renderStingToBuffers()` eliminating the intermediate 256-frame temporary block buffers.
- `packages/audio/src/stings/wasm.test.ts` — Verifies `<= 4,096 B` zero-import `.wasm` parity, pure-TS fallback, `<= 1e-6` float32 parity across all 6 `STING_KINDS`, soft limiter / mute / irregular block chunking, and Rule-9 `10x` `@arcward/perfkit` `measureBudget` compliance.
- `docs/log/2026-12-09-audio-stings-voice-wasm.md` — This session log.

## Measurements

### Binary Footprint & Numerical Parity

- **Compiled WASM binary:** `1,277 bytes` (`<= 4,096 B` synchronous `new WebAssembly.Module(...)` limit), `0` imports, exports `['mem', 'renderBlock']`.
- **Float32 parity vs TS fallback** (across all 6 `STING_KINDS` — `ui-click`, `survey-tick`, `waypoint-lock`, `discovery`, `dawn`, `arch-reveal` — with intensity `0.25..1.0`, stereo/mono, gain saturation `4.0`, and irregular block sizes):
  - Max absolute sample error: `2.980e-8` (limit `<= 1.000e-6`).

### CPU Throughput (Post-Final-Edit Isolated Benchmark)

Measured after the final code edit on Node `v22` via standalone median-of-12 rounds (`node -e`, 10 warmup iterations):

| Workload | Pure TS (`ms`) | WAT/WASM (`ms`) | Speedup | Per Quantum |
| --- | ---: | ---: | ---: | ---: |
| `375 x 128` streaming `'discovery'` quanta (`48k` frames @ `48 kHz`) | `2.8910 ms` | `0.9101 ms` | **`3.18x`** | `2.43 µs` |
| Offline `renderStingToBuffers('dawn', 48000)` (`~2.8s` @ `48 kHz`) | `40.9023 ms` | `12.5370 ms` | **`3.26x`** | — |

CI `measureBudget` (`@arcward/perfkit`, Rule 9 `10x` cap):
- `src/stings/wasm.test.ts`: `375 x 128` `'discovery'` quanta `normalisedMs = 0.211 ms` (real budget `1.5 ms`, CI limit `15.0 ms`).
- `src/stings/stings.test.ts`: 128-frame stereo `'discovery'` `raw = 0.0047 ms`, `normalised = 0.0047 ms` (`factor = 1.00`, budget `< 0.10 ms`).

## Checks Run (Post-Final Edit)

- `node packages/audio/src/stings/wasm/build.ts --check` — PASS (`1,277 bytes <= 4,096 B`, `.wasm` & `bytes.ts` match `.wat`)
- `pnpm exec biome check packages/audio/src/stings/voice.ts packages/audio/src/stings/wasm.test.ts packages/audio/src/stings/wasm/index.ts packages/audio/src/stings/wasm/build.ts packages/audio/src/stings/wasm/bytes.ts` — PASS (`5` files)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo run typecheck lint --affected` — PASS (`14/14` tasks, `1.843s`)
- `pnpm --filter @arcward/audio exec vitest run --project node` — PASS (`27/27` files, `170/170` tests, `2.08s`)
- `pnpm --filter @arcward/web exec vitest run --project node` — PASS (`116/116` files, `531/531` tests, `6.85s`)
- `pnpm --filter @arcward/web build` — PASS (`1.61s`)
