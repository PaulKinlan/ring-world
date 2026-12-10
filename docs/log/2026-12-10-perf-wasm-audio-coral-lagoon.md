# 2026-12-10 — Hand-Written WAT/WASM AudioWorklet DSP Kernel for `@arcward/audio` Coral Lagoon (`Refs #173`)

- **Tool / Model:** Antigravity (`gemini-4-neon-high`), worker `render-trees`
- **Branch:** `antigravity/perf-wasm-audio-coral-lagoon` (from `origin/main` `9ced9df79`)
- **Scope (`9` files, strictly inside `packages/audio/src/coral-lagoon/` + log):**
  - `packages/audio/src/coral-lagoon/wasm/coral-lagoon-kernel.wat`
  - `packages/audio/src/coral-lagoon/wasm/coral-lagoon-kernel.wasm` (`2,321 B <= 4,096 B`)
  - `packages/audio/src/coral-lagoon/wasm/build.ts`
  - `packages/audio/src/coral-lagoon/wasm/bytes.ts`
  - `packages/audio/src/coral-lagoon/wasm/index.ts`
  - `packages/audio/src/coral-lagoon/engine.ts`
  - `packages/audio/src/coral-lagoon/public.ts`
  - `packages/audio/src/coral-lagoon/wasm.test.ts`
  - `docs/log/2026-12-10-perf-wasm-audio-coral-lagoon.md`
  - Zero edits to `packages/audio/src/index.ts` (already re-exports `./coral-lagoon/public.ts`), `packages/audio/src/workbench.test.ts`, `aurora-choir/`, `redwood-canopy/`, `tidal-estuary/`, `rim-ascender/`, `packages/core/`, `apps/web/`, `README.md`, or `pnpm-lock.yaml`.

## What changed

### 1. Zero-Import Hand-Written WAT/WASM AudioWorklet Kernel (`packages/audio/src/coral-lagoon/wasm/coral-lagoon-kernel.wat`)
- Compiled with `wat2wasm` to **`2,321 B`** (`<= 4,096 B` synchronous AudioWorklet/main-thread cap), **`0` WASM imports**, static 1-page **`65,536 B`** linear memory (`(memory (export "mem") 1 1)`, `0` `memory.grow`), exporting `mem` and `renderBlock(frames, flushEnd)`.
- Synthesizes the complete `CoralLagoonEngine` sample loop inside WASM:
  - Bit-exact `XorShift32` stereo PRNG, 4x Zavalishin `TptSvf` bandpass filters (stereo shallow surf wash + cross-mixed resonant sub-swell), smoothed continuous bed envelopes & wave LFO modulation (`$sin` 8-term range-reduced polynomial), full 6-voice SoA transient pool (snapping-shrimp cavitation crackles + rising-pitch Minnaert reef bubble pops, including in-loop stochastic inter-arrival scheduling & constant-power stereo panning), denormal flushing (`1e-20`), `softClip`, and `monoAudio` mid fold-down.
- Static 1-page memory layout (`33,792 B` used out of `65,536 B`, `31,744 B` headroom):
  - `0..327`: `f64[41]` scalar parameters, smoothed envelopes, peak tracker, and 4x `TptSvf` states.
  - `512..551`: `i32[10]` PRNG state, transient countdown timers, voice steal cursor, telemetry counters, and mode flags.
  - `640..879`: 6-voice SoA pool (`i32[6]` active/kind + `8 x f32[6]` phase/freq/sweep/env/decay/gainL/gainR/overtoneRatio, preserving exact `Float32Array` rounding parity).
  - `1024..17,407` & `17,408..33,791`: stereo `f32[4096]` output PCM buffers (`renderBlock` guards `frames <= 0` and clamps `<= 4096`; `engine.ts` chunks arbitrary larger buffers seamlessly with `flushEnd` on the final chunk).

### 2. AudioWorklet-Safe Runtime & Pure-TS Fallback (`wasm/index.ts`, `engine.ts`, `public.ts`)
- Pure-JS RFC 4648 base64 decoder (`decodeCoralLagoonWasmBase64` via `B64_LUT`, zero runtime `atob` or `Buffer.` usage — safe inside `AudioWorkletGlobalScope`, Web Workers, and Node).
- Preserves exact `0.0000` silence fast-path for vacuum, wrecked hulks, Option B windows, and settled idle states before WASM dispatch.
- Full per-call state sync keeps multiple interleaved `CoralLagoonEngine` instances completely isolated and allows seamless mid-stream `setCoralLagoonWasmEnabled(true/false)` toggling.
- Exported `isCoralLagoonWasmAvailable`, `isCoralLagoonWasmEnabled`, and `setCoralLagoonWasmEnabled` via `packages/audio/src/coral-lagoon/public.ts` (re-exported by `packages/audio/src/index.ts`).

## Verification

### Off-GPU verification (pre-`[gpu-lock]`)
- `node packages/audio/src/coral-lagoon/wasm/build.ts --check`: PASS (`coral-lagoon-kernel.wasm` `2,321 B <= 4,096 B`, bit-exact vs `.wat` & `bytes.ts`)
- `pnpm exec biome check --write --vcs-enabled=false packages/audio/src/coral-lagoon/`: PASS (`10` files clean)
- `pnpm --filter @arcward/audio exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/audio exec vitest run --project node src/coral-lagoon/coral-lagoon.test.ts src/coral-lagoon/wasm.test.ts`: PASS (`2/2` files, `10/10` tests in `425 ms`)
  - Differential Float32 parity across all 4 reef modes (`atoll-reef`, `kelp-cove`, `tide-pool`, `biolum-shoal`), `reducedMotion`, manual + stochastic shrimp/bubble transients, `5,000`-frame multi-chunking, `monoAudio` bit-identity, aliased `outL === outR`, `0.0000` silence fast-path, interleaved dual-engine mid-stream WASM<->TS toggling, and missing/throwing `WebAssembly` fallback: **`maxAbsDiff = 3.553e-15`** (`< 1e-6`).
  - Rule-9 `measureBudget` (`128`-frame AudioWorklet @ `48 kHz`):
    - Heavy-polyphony benchmark (`wasm.test.ts`): **WASM `0.0196 ms/block` (`norm = 0.0175 ms`)** vs **TS `0.0423 ms/block`** -> **`2.16x` speedup** (`factor = 1.13`, `0.50 ms` 10x CI cap).
    - Steady reef bed (`coral-lagoon.test.ts`): **`norm = 0.00427 ms/block`** (`<= 0.05 ms` real AudioWorklet budget).
- `pnpm check --browser=none --no-shared-browser`: PASS in `15 s`:
  - Repo checks: `17/17` passed (`2.7 s`, incl. `wasm-budget`, `exports`, `determinism`, `layers`, `pr-quality-guards`)
  - Typecheck, lint, Node tests, and build (affected): `7/7` tasks passed in `11.9 s` (`@arcward/audio:lint` `449` files clean, `@arcward/audio:typecheck`, `@arcward/audio:test:node` **`94/94` files / `544/544` tests**, `@arcward/web:typecheck`, `@arcward/web:build`, `@arcward/web:test:node` **`265/265` files / `1,510/1,510` tests**)
  - Steady-state polyphony range across runs: **`2.08x–2.16x`** (`wasm = 0.0196–0.0205 ms/block` vs `ts = 0.0423–0.0427 ms/block`; steady reef bed `0.00193–0.00427 ms/block` vs `0.05 ms` real AudioWorklet budget).
- Hygiene scan: `0` `/Users/` paths, `0` `#8544` IP hits, `0` runtime `atob`/`Buffer.` usage.

### Full GPU `pnpm check` (under `[gpu-lock CLAIM]` on latest `origin/main` `4b7c78e90`)
- Merged `origin/main` (`4b7c78e90`, includes the `#4725` hotfix) cleanly into `antigravity/perf-wasm-audio-coral-lagoon` (`136763808`); `0` lines changed in `packages/audio/src/coral-lagoon/` vs `631612919`. `pnpm install --frozen-lockfile --prefer-offline` up to date; `node packages/audio/src/coral-lagoon/wasm/build.ts --check` PASS (`2,321 B <= 4,096 B`).
- `pnpm check` passed on `136763808` in `24 s`:
  - Repo checks: `17/17` passed (`3.1 s`)
  - Typecheck, lint, Node tests, and build (affected): passed in `12.9 s` (`@arcward/audio:lint` `453` files clean, `@arcward/audio:test:node` `95/95` files / `548/548` tests, `@arcward/web:test:node` `268/268` files / `1,527/1,527` tests + `vite build`)
  - Browser tests (`@arcward/audio`): `14 passed (14)` files / `32 passed (32)` tests in `5.72 s` (`6.8 s` total)
- Parity in this run: `maxAbsDiff = 3.553e-15`. The speed test in this run reported `8.05x`, but under a contended runner (`factor = 6.00`, TS inflated to `0.1625 ms/block`), so it is not used as a speedup figure; the representative range stays `2.08x–2.16x` (`factor` `1.13`–`2.22`) from the runs above.
