# 2026-12-10 — Zero-Import Hand-Written WAT/WASM DSP Kernel for `packages/audio/src/tidal-estuary/`

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-terrain`)
- **Branch:** `antigravity/perf-wasm-audio-tidal-estuary`
- **Scope (strictly disjoint — `packages/audio/src/tidal-estuary/` & `docs/log/` only; `0` edits to `packages/audio/src/index.ts`, `workbench.test.ts`, `packages/core`, `apps/web`, `README.md`, or `pnpm-lock.yaml`):**
  - `packages/audio/src/tidal-estuary/wasm/tidal-estuary-kernel.wat`
  - `packages/audio/src/tidal-estuary/wasm/tidal-estuary-kernel.wasm`
  - `packages/audio/src/tidal-estuary/wasm/build.ts`
  - `packages/audio/src/tidal-estuary/wasm/bytes.ts`
  - `packages/audio/src/tidal-estuary/wasm/index.ts`
  - `packages/audio/src/tidal-estuary/engine.ts`
  - `packages/audio/src/tidal-estuary/public.ts`
  - `packages/audio/src/tidal-estuary/wasm.test.ts`
  - `docs/log/2026-12-10-perf-wasm-audio-tidal-estuary.md`

## What was built

1. **Zero-import hand-written WAT/WASM DSP kernel (`tidal-estuary-kernel.wat`):**
   - Compiles cleanly to **`3,365 B <= 4,096 B`** synchronous compilation budget (`AudioWorkletGlobalScope`, browser main threads, Web Workers, and Node) with **`0` WASM imports**, static 1-page linear memory (`(memory (export "mem") 1 1)`, `65,536 B`, `0` `memory.grow`), and bit-exact `wat2wasm` reproducibility (`build.ts --check`).
   - Accelerates the full per-sample stereo DSP hot loop of `TidalEstuaryEngine`:
     - Deterministic xorshift32 noise & autonomous mudflat bubble / dusk marsh call inter-arrival scheduling (`$spawnVoice` + `$allocVoice`).
     - 4 Zavalishin TPT state-variable bandpass filters (`reedL`, `reedR`, `tideL`, `tideR`) + smooth 45 ms bed envelopes + tidal swell LFO (frozen under `reducedMotion`).
     - 6-voice Structure-of-Arrays (SoA) transient pool stored in `f32` linear memory (matching `engine.ts`'s `Float32Array` rounding bit-for-bit across long upward/downward pitch sweeps and trills).
     - Denormal flushing (`<= 1e-20`), soft saturation clipping (`knee = 0.75`, `slope = 0.35`), bit-identical `monoAudio` fold-down (including aliased `outR === outL`), and `<= 4,096`-frame chunk clamping.
2. **AudioWorklet-safe runtime loader & transparent TS fallback (`wasm/index.ts`, `engine.ts`, `public.ts`):**
   - Pure-JS `B64_LUT` base64 decoder (`0` runtime `atob`/`Buffer` dependencies).
   - Automatic transparent fallback to pure-TS `#processTs` whenever `WebAssembly` is unavailable, throws (e.g., strict CSP), or is disabled via `setTidalEstuaryWasmEnabled(false)`.
   - Exported `isTidalEstuaryWasmAvailable`, `isTidalEstuaryWasmEnabled`, and `setTidalEstuaryWasmEnabled` from `public.ts` (re-exported via existing `packages/audio/src/index.ts`).

## Measurements & Off-GPU Verification

- **WAT/WASM binary check (`build.ts --check`):** `OK: tidal-estuary-kernel.wasm (3365 B <= 4096 B) and bytes.ts match tidal-estuary-kernel.wat` (`0` imports, `1` static page, `0` `memory.grow`).
- **Differential Float32 parity (`wasm.test.ts` — all 4 modes `mangrove-delta` / `tidal-flats` / `salt-marsh` / `cenote-basin`, autonomous + manual voices, `monoAudio`, `reducedMotion`, aliased `outR === outL`, vacuum/Option B cutoff, `5,000`-frame multi-chunk, dual-engine interleaving, mid-stream TS<->WASM toggle):** **`maxAbsDiff = 1.490e-8`** (`< 1.000e-6` limit; exact `bubbleCount` & `callCount` parity).
- **Rule-9 AudioWorklet CPU budget (`128`-frame stereo block @ `48 kHz`, saturated 6 voices + 4 TPT SVFs, `@arcward/perfkit` `measureBudget`, `10` repeats):**
  - **WASM kernel:** **`0.0098–0.0112 ms`** raw (`norm = 0.0098–0.0112 ms`, `runnerFactor = 1.00–1.17`, real budget `<= 0.05 ms`, `10x` CI cap `0.50 ms`).
  - **Pure TS fallback:** **`0.0449–0.0467 ms`** raw (`norm = 0.0449–0.0467 ms`).
  - **Measured WASM vs TS speedup:** **`4.09×–4.73×`**!
- **Node test suite (`--project node --repeats 10`):** `2/2` files (`tidal-estuary.test.ts`, `wasm.test.ts`), `14/14` tests × `10` repeats PASS in `1.93 s`.
- **Full GPU / browser `pnpm check` (`pnpm install --frozen-lockfile --prefer-offline`):**
  - Uncached on merge commit **`ecb8fe815`** (merged latest `origin/main` `4b7c78e90` post-`#4725`, `0` edits in `packages/audio/` beyond Part-1 PASS `dff9eed62`): **`pnpm check passed on ecb8fe815 in 28 s`** (`17/17` repo checks `2.9 s`, affected `@arcward/audio` + `@arcward/web` tasks PASS, uncached `@arcward/audio:test:browser` **`14 passed (14)` files / `32 passed (32)` tests in `5.96 s`**).
