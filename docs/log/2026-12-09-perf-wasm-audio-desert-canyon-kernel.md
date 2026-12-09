# perf(audio): desert-canyon WebAssembly DSP kernel

- **Tool / Model:** Antigravity (`render-trees`, Claude)
- **Branch:** `antigravity/perf-wasm-audio-desert-canyon-kernel`
- **Issue / Task:** `#9054` Step 3 (`Refs #736, #2219`) — WebAssembly linear-memory DSP kernel for `@arcward/audio` `desert-canyon`

## What Changed

1. Added `packages/audio/src/desert-canyon/wasm/desert-canyon-kernel.wat` implementing the full per-sample `renderBlock` stereo DSP kernel in self-contained WebAssembly:
   - `0` imports, static 1-page exported linear memory `(memory (export "mem") 1)` (`65,536 B`, no dynamic memory growth).
   - Deterministic `xorshift32` PRNG, de-zippered envelopes (`45 ms`), singing sand dune dual harmonic oscillators + LFO + low-pass, dual SVF canyon rock-slot bandpass flutes + gust LFOs, 6-voice fixed pool salt-flat thermal crackle ticks (with stochastic cooldown spawning, exact PRNG order, `$expNeg` decay, and constant-power `$sin`/`cos` panning), wind-modulated high-band sand-saltation granular whisper, mono fold-down, `softLimit` (`x / (1 + 0.35 * |x|)`), denormal flushing (`1e-24`), and per-block `peakAbs` tracking.
2. Compiled to `packages/audio/src/desert-canyon/wasm/desert-canyon-kernel.wasm` (**`3,569 B <= 4,096 B`**) and generated `packages/audio/src/desert-canyon/wasm/bytes.ts` via `packages/audio/src/desert-canyon/wasm/build.ts` (with `--check` parity verification).
3. Added `packages/audio/src/desert-canyon/wasm/runtime.ts` with pure-JS `B64_LOOKUP` decoder (zero `atob` / `Buffer`), per-instance `WebAssembly.Instance` linear-memory views (`scalI32`, `rngU32`, `scalF64`, `crkActive`, `crkPhase`, `crkPhaseInc`, `crkAmp`, `crkDecay`, `crkPanL`, `crkPanR`, `outL`, `outR`), pure-TS `ArrayBuffer` backing fallback when `WebAssembly` is missing or compilation throws, and `setForceDesertCanyonTsFallback` test toggle.
4. Wired `packages/audio/src/desert-canyon/engine.ts` (`DesertCanyonEngine`) to bind directly to `createDesertCanyonWasmViews()`, run chunked `<= 4,096`-frame blocks through WASM with zero per-block heap allocations (`outL.set(outL128)` fast path on aligned `128`-frame worklet renders), preserve exact `0.0000` silent fast-path, `triggerCrackle()`, `#renderChunkTs` fallback parity, `stats()` telemetry, and `usesWasm`.
5. Added `packages/audio/src/desert-canyon/wasm.test.ts` testing binary/build-check invariants (when `wat2wasm` is installed), out-of-range block clamping (`0`, `-8`, `20_000`), pure-JS decode with `atob === undefined`, `<= 1e-6` Float32 parity across `44.1 / 48 / 96 kHz` (`desert-dunes-v1`, `badlands-hoodoos-v1`, `salt-flats-v1` + auto/manual crackles, `canyon-rift-v1`, mono, `reducedMotion`, vacuum fade, `5,000`-frame chunking, dual interleaved engines, mid-stream WASM <-> TS toggle), `WebAssembly === undefined` and throwing `WebAssembly.Module` fallbacks, and Rule-9 CPU budget comparison.

## Measurements (`2026-12-09`)

- **WASM Binary Size:** `desert-canyon-kernel.wasm` = **`3,569 B`** (budget `<= 4,096 B`, `0` imports, `1` static memory page = `65,536 B`).
- **Checks on committed workspace:**
  - `node packages/audio/src/desert-canyon/wasm/build.ts --check` -> PASS (`desert-canyon-kernel.wasm: 3569 bytes (<= 4096)`).
  - `biome check --write packages/audio/src/desert-canyon` -> `Checked 10 files in 9ms. No fixes applied.`
  - `pnpm --filter @arcward/audio run typecheck` -> `0` errors.
  - `pnpm --filter @arcward/audio exec vitest run --project node` -> `58/58` files, `347/347` tests PASS:
    - `[audio desert-canyon] 128-frame block raw=0.0059 ms normalised=0.0059 ms factor=1.00 (budget=0.05 ms)`
    - `[desert-canyon-wasm] maxFloat32Diff=0.000e+0 (budget <= 1e-6)`
    - `[desert-canyon-wasm] block(128): WASM=6.20 us vs TS=13.41 us (2.16x), norm=6.20 us`
  - `node tools/check/src/cli.ts` -> `17/17` repo checks PASS.
  - `pnpm --filter @arcward/web run build` -> built cleanly in `1.05s`.
