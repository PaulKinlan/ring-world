# 2026-12-10 — `perf-wasm-audio-aurora-choir`

- **Tool / Model:** Antigravity (`render-post`, `gemini-4-neon-high`)
- **Task:** Pure hand-written zero-import WAT/WASM AudioWorklet DSP kernel for `packages/audio/src/aurora-choir/`
- **Branch:** `antigravity/perf-wasm-audio-aurora-choir` (off `origin/main` `b792aa2c8`)

## What Changed

1. **`packages/audio/src/aurora-choir/wasm/aurora-choir-kernel.wat` + `aurora-choir-kernel.wasm` (`2,611 B <= 4,096 B`) + `bytes.ts` + `build.ts`:**
   - Pure hand-written zero-import WebAssembly DSP kernel with static 1-page memory (`(memory (export "mem") 1 1)`, `65,536 B`, `0` `memory.grow`), exporting `mem` and `renderBlock(frames, flushEnd)`.
   - Executes the entire per-sample inner loop in native WASM: 45 ms exponential parameter smoothing (6 channels), 3-partial harmonic glass-ribbon choir + stereo detune + `<= 0.16 Hz` breathing LFO via degree-13 Horner `$sinRad` (`|err| < 7e-10`), stereo TPT SVF bandpass magnetospheric whisper with deterministic `XorShift32` PRNGs (`0x1p-31` exact binary scaling), fixed 6-voice electrophonic glint & eclipse chime SoA pool (preserving exact `f32` envelope decay semantics), optional bit-identical `monoAudio` fold-down, denormal flushing (`<= 1e-20`), C1 soft-knee clipping (`knee = 0.72`, `headroom = 0.26`), non-finite guards, chunk frame clamping (`[0, 4096]`), and block telemetry accumulators.
   - `build.ts` compiles `.wat -> .wasm` via `wat2wasm`, enforces `<= 4,096 B` + `0` imports + `WebAssembly.validate`, generates `bytes.ts`, and verifies byte-exact parity under `--check`.

2. **`packages/audio/src/aurora-choir/wasm/index.ts`:**
   - Pure-JS `AudioWorkletGlobalScope`-safe base64 decoder (`0` runtime `atob`/`Buffer`), lazy synchronous `WebAssembly.Module`/`Instance` initialization, pre-allocated `Float64Array`/`Float32Array`/`Int32Array`/`Uint32Array` views (`outL128`/`outR128`/`outL4096`/`outR4096`) for literal zero-allocation `process()`, and automatic pure-TS fallback when `WebAssembly` is unavailable, throws, or is disabled.
   - Exports `isAuroraChoirWasmAvailable`, `isAuroraChoirWasmEnabled`, `setAuroraChoirWasmEnabled` (re-exported via `packages/audio/src/aurora-choir/public.ts`, with `0` edits to `packages/audio/src/index.ts`).

3. **`packages/audio/src/aurora-choir/engine.ts` + `public.ts`:**
   - Transparently warms the static WASM kernel in the constructor (preserving `0` `Float32Array` allocations inside `AuroraChoirProcessor.process`) and routes `process(outL, outR)` through `#processWasm` in `<= 4096`-frame chunks, preserving exact `0.0000` idle/vacuum fast-path silence, spontaneous glint scheduling, block-rate SVF updates, and full pure-TS fallback (`#processTs`).

4. **`packages/audio/src/aurora-choir/wasm.test.ts`:**
   - Verifies `<= 4,096 B` size, `0` imports, static 1-page memory (`0` `memory.grow`), `atob`/`Buffer`-free decoding, `build.ts --check` parity, chunk bounds (`0`, `-16`, `20_000`), non-finite & denormal guards, missing/throwing/disabled `WebAssembly` TS fallbacks, `< 1e-6` Float32 parity across all 4 modes + Option B skylight + glints/chimes + `monoAudio` bit-identity + vacuum silence + `5,000`-frame multi-chunk blocks, dual-engine isolation, mid-stream TS <-> WASM toggling, and Rule-9 128-frame AudioWorklet CPU speedup via `measureBudget`.

## Verification

### Off-GPU Checks (draft push / Part-1 audit)
- `node --experimental-strip-types packages/audio/src/aurora-choir/wasm/build.ts --check`: **OK (`2,611 B <= 4,096 B`, byte-exact `.wasm` & `bytes.ts`)**
- `./node_modules/.bin/biome check packages/audio/src/aurora-choir/`: **10 files clean, 0 fixes**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- `--repeats 10` (`aurora-choir.test.ts` + `wasm.test.ts`): **`2/2` files, `11/11` tests x10 PASS in `4.61 s`**:
  - Differential Float32 parity across all regimes: **`maxAbsDiff = 2.980e-8`** (`0.5` Float32 LSB, `< 1e-6` limit)
  - 128-frame AudioWorklet CPU speedup (full 6-voice + choir + stereo SVF stress): **`wasm = 0.0141–0.0154 ms` (`norm = 0.0062–0.0153 ms`) vs `ts = 0.0366–0.0421 ms` -> `2.40x–2.84x` speedup** (real budget `<= 0.05 ms`, Rule-9 `10x` cap `< 0.50 ms`)
  - `aurora-choir.test.ts` (incl. `F32Proxy` `0` `Float32Array` allocs): **`0.0088–0.0134 ms` per 128-frame block**
- `pnpm check --browser=none`: **PASS in `17 s`** (`17/17` repo checks incl. `wasm-budget`, `exports`, `perf-now`, `test-hygiene`, `pr-quality-guards`; `@arcward/audio:lint` `441` files clean; `@arcward/audio:typecheck` clean; `@arcward/audio:test:node` **`92/92` files / `535/535` tests**; `@arcward/web:typecheck` clean; `@arcward/web:test:node` **`265/265` files / `1,510/1,510` tests**; `@arcward/web:build` PASS); **`0` `#8544` IP / hygiene hits**.

### Full `pnpm check` (`[gpu-lock]`, merged `origin/main` `4b7c78e90`)
- A first attempt on `423b8aa39` (merged `origin/main` `ae7d4e2e2`) failed only in `@arcward/web:test:node`, from an `EnvironmentTeardownError` race in `apps/web/src/flags/core-graduation-w6.test.ts`. That file is outside this task. I fixed it separately (`#4723` / PR `#4725`, `docs/log/2026-12-10-fix-4723-core-graduation-w6-teardown.md`) and it merged before this re-run.
- `build.ts --check`: OK (`2,611 B <= 4,096 B`), and `0` lines changed in `packages/audio/src/aurora-choir/` since Part-1 PASS `c4c078e2e`.
- **`pnpm check passed on e533423d4 in 38 s`**:
  - `17/17` repo checks (`2.9 s`).
  - `7/7` affected tasks (`24.8 s`):
    - `@arcward/audio:test:node`: **`95/95` files / `550/550` tests**.
    - `@arcward/web:test:node`: **`268/268` files / `1,527/1,527` tests**.
    - `@arcward/web:build`: PASS.
  - Uncached `@arcward/audio:test:browser`: **`14/14` files / `32/32` tests** in `8.4 s`.
