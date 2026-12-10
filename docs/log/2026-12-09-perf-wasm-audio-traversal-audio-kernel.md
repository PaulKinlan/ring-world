# perf(audio): traversal-audio WebAssembly DSP kernel

- **Tool / Model:** Antigravity (`render-trees`, Claude)
- **Branch:** `antigravity/perf-wasm-audio-traversal-audio-kernel`
- **Issue / Task:** `#9054` Step 2 (`Refs #736, #2219`) — WebAssembly SIMD / linear-memory DSP kernel for `@arcward/audio` `traversal-audio`

## What Changed

1. Added `packages/audio/src/traversal-audio/wasm/traversal-audio-kernel.wat` implementing the full per-sample `renderBlock` stereo DSP kernel in self-contained WebAssembly:
   - `0` imports, static 1-page exported linear memory `(memory (export "mem") 1)` (`65,536 B`, `0` `memory.grow`).
   - Deterministic `xorshift32` PRNG, dual aero turbulence low-pass + high-pass filter channels (plus LFO wind modulation, glider whistle resonant bandpass, and speed-dash shimmer), 6-voice (`<< 8` byte-stride) exponential-envelope footstep/impact synthesis with band-limited noise grit, body pitch drop, and high-frequency harmonic sparkle, `softLimit(0.68..0.90)` output ceiling, mono fold-down, denormal flushing (`1e-24`), and per-block `blockPeak` tracking.
2. Compiled to `packages/audio/src/traversal-audio/wasm/traversal-audio-kernel.wasm` (**`1,923 B <= 4,096 B`**) and generated `packages/audio/src/traversal-audio/wasm/bytes.ts` via `packages/audio/src/traversal-audio/wasm/build.ts` (with `--check` parity verification).
3. Added `packages/audio/src/traversal-audio/wasm/runtime.ts` with pure-JS `B64_LOOKUP` decoder (zero `atob` / `Buffer`), per-instance `WebAssembly.Instance` linear-memory views (`scalI32`, `rngU32`, `scalF64`, `voiceI32`, `voiceF64`, `outL`, `outR`), pure-TS typed-array backing fallback when `WebAssembly` is missing or compilation throws, and `setForceTraversalAudioTsFallback` test toggle.
4. Wired `packages/audio/src/traversal-audio/engine.ts` (`TraversalAudioEngine`) to bind directly to `createTraversalAudioWasmViews()`, execute chunked `<= 4,096`-frame blocks through WASM with zero per-block heap allocations (`outL.set(outL128)` fast path on aligned `128`-frame worklet renders), preserve `#processBlockTs` parity and `getStats()` peak/voice telemetry, and keep `trigger()` / silent fast-path identical.
5. Added `packages/audio/src/traversal-audio/wasm.test.ts` testing binary/build-check invariants (when `wat2wasm` is installed), `<= 1e-6` Float32 parity across `44.1 / 48 / 96 kHz` (all 6 terrain surfaces, glider/flight/dash aero, mono, `5,000`-frame chunking, dual interleaved instances, mid-stream WASM <-> TS toggle), `WebAssembly === undefined` and throwing `WebAssembly.Module` fallbacks, and Rule-9 CPU budget comparison.

## Measurements (`2026-12-09`)

- **WASM Binary Size:** `traversal-audio-kernel.wasm` = **`1,923 B`** (budget `<= 4,096 B`, `0` imports, `1` static memory page = `65,536 B`).
- **Checks on latest state:**
  - `node packages/audio/src/traversal-audio/wasm/build.ts --check` -> PASS (`traversal-audio-kernel.wasm: 1923 bytes (<= 4096)`).
  - `biome check --write packages/audio/src/traversal-audio` -> `0` errors.
  - `pnpm --filter @arcward/audio run typecheck` -> `0` errors.
  - `pnpm --filter @arcward/audio exec vitest run --project node` -> `58/58` files, `348/348` tests PASS:
    - `[audio traversal-audio] 128-frame glider+6-voice block raw=0.0083 ms normalised=0.0083 ms factor=1.00 (budget=0.25 ms)`
    - `[traversal-audio-wasm] glider+6-voice(128): WASM=2.76 us vs TS=29.73 us (10.76x), norm=2.76 us`
  - `node tools/check/src/cli.ts` -> `17/17` repo checks PASS.
  - `pnpm --filter @arcward/web run build` -> built in `970ms`.
