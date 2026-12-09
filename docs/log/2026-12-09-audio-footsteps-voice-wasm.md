# Session Log: Zero-Import WAT/WASM DSP Kernel for `FootstepVoice` (`@arcward/audio`)

- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm worker `light`)
- **Date:** 2026-12-09
- **Issue:** Refs #736, #1172, `2026-12-09-wat-wasm-for-hot-algorithms`

## What I Did

1. **Zero-import WAT/WASM kernel (`packages/audio/src/footsteps/wasm/`):**
   - Wrote [`footsteps-kernel.wat`](../../packages/audio/src/footsteps/wasm/footsteps-kernel.wat) and compiled [`footsteps-kernel.wasm`](../../packages/audio/src/footsteps/wasm/footsteps-kernel.wasm) (`1,761 bytes <= 4,096 B` synchronous cap, `0` imports) via [`build.ts`](../../packages/audio/src/footsteps/wasm/build.ts), generating [`bytes.ts`](../../packages/audio/src/footsteps/wasm/bytes.ts).
   - Implements the complete 4-slot polyphonic DSP hot loop inside a single 64 KiB page (`$renderBlock` supporting up to `4,096` frames/call, looped in `FootstepVoice.render` for arbitrary lengths): raised-cosine attack smoothing, downward-gliding thump oscillator, `XorShift32` PRNG + `TptSvf` bandpass + sand/snow granular crunch modulation, dual-mode resonances with water-bubble pitch chirp, degree-15 `f64` Horner `sin` polynomial (`< 1e-12` error), `0.85` soft limiter, stereo/mono downmix, and `1e-20` denormal flushing.
   - Wrote synchronous runtime loader [`index.ts`](../../packages/audio/src/footsteps/wasm/index.ts) with an `atob`/`Buffer`-free pure-JS base64 decoder (`AudioWorkletGlobalScope`-safe), lazy single-owner linear-memory caching (zero state copy in steady-state single-voice `AudioWorklet` playback, clean multi-instance interleaving via owner flush), pre-allocated `q128L`/`q128R` 128-frame slice views (zero per-quantum JS allocations), and automatic TS fallback for `workerd` / missing `WebAssembly`.
2. **Integrated cleanly into [`packages/audio/src/footsteps/voice.ts`](../../packages/audio/src/footsteps/voice.ts):**
   - Backed `FootstepVoice` by a single pre-allocated `832 B` `ArrayBuffer` shared seamlessly between WASM and TS fallback, preserving exact `FootstepVoice` public API and zero-cost idle/vacuum silence paths.
   - Left `packages/audio/src/footsteps/{footsteps.test.ts,start.ts}` and `packages/audio/src/index.ts` strictly untouched.
3. **Added parity, isolation & budget test suite ([`packages/audio/src/footsteps/wasm.test.ts`](../../packages/audio/src/footsteps/wasm.test.ts)):**
   - Verified `1,761 B <= 4,096 B` synchronous `WebAssembly.Module` compilation with `0` imports, `<= 1e-6` float32 parity (`maxAbsDiff = 2.328e-10`) across all `7` materials (`grass`, `sand`, `rock`, `snow`, `water`, `foundation`, `metal`), `step`/`land`, `mono`, `right === null`, `6`-trigger voice stealing, `44.1 / 48 / 96 kHz` rates, interleaved voices, `> 4,096`-frame chunking, mid-step TS fallback transition, denormal/vacuum flushing, and Rule-9 constant `10x` ceiling (`< 1.0 ms`).

## Measurements (`@arcward/perfkit` `measureBudget`, `48 kHz`, `128`-frame `4`-slot stereo quantum)

- **Pre-WASM TypeScript baseline (`footsteps.test.ts`, `factor=1.00`):** `0.0394 ms/quantum`.
- **WASM (`footsteps-kernel.wasm`, `1,761 B`):** `0.0132–0.0148 ms/quantum` raw (`0.0035–0.0085 ms` normalised) — **`2.66x–2.98x` faster than pre-WASM TypeScript** (`10.72x` faster than shared-buffer TS fallback `0.1589 ms/quantum`).
- **Parity (`7` materials + multi-rate + voice stealing):** `maxAbsDiff = 2.328e-10` (`<= 1e-6`).

## Checks (Post Final Code Edit)

- `pnpm exec biome check --write packages/audio/src/footsteps/wasm/ packages/audio/src/footsteps/voice.ts packages/audio/src/footsteps/wasm.test.ts`: PASS (`Checked 5 files`, `No fixes applied`).
- `node --experimental-strip-types packages/audio/src/footsteps/wasm/build.ts --check`: PASS (`footsteps-kernel.wasm: 1761 bytes (<= 4096)`).
- `pnpm --filter @arcward/audio exec tsc --noEmit`: PASS (`0` errors).
- `pnpm --filter @arcward/audio exec vitest run`: **`41 passed (41)` files, `201 passed (201)` tests PASS** (Node + `chromium-isolated` `AudioWorklet` `start.browser.test.ts`, including `src/footsteps/start.browser.test.ts` `2/2` `352ms`).
- `pnpm exec turbo run typecheck lint --affected`: PASS (`12 successful, 12 total`).
- `pnpm --filter @arcward/web run build`: PASS (`built in 902ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
