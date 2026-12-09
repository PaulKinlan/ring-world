# 2026-12-09 — Audio `echo-stones` Voice WAT/WASM Kernel (`#736`)

Tool / Model: `antigravity` (`render-taa`, `hydrogen-l-tf-high`)  
Branch: `antigravity/perf-audio-echo-stones-voice-wasm` (based on `origin/main` `07e08c89`)  
PR Link: `Refs #736` (14th and final `@arcward/audio` 48 kHz AudioWorklet DSP kernel)

## What Was Built

1. **Zero-import synchronous WAT/WASM DSP kernel (`packages/audio/src/echo-stones/wasm/`)**:
   - `echo-stones-kernel.wat` compiled via `build.ts` to **`echo-stones-kernel.wasm` (`2,771 bytes <= 4,096 B`)** and inlined as base64 in `bytes.ts`.
   - `0` imports, `1` 64 KiB linear memory page, exports `['mem', 'renderBlock']`, `WebAssembly.validate === true`.
   - `index.ts` decodes base64 cleanly with a pure-JS `atob`-free decoder (`decodeEchoStonesWasmBase64`) safe inside `AudioWorkletGlobalScope`, exports `ECHO_STONES_WASM_MAX_FRAMES = 4096`, `getEchoStonesWasmKernel()`, `setForceEchoStonesTsFallback()`, and `resetEchoStonesWasmForTests()`, and pre-allocates zero-allocation typed views (`stateF64`, `stateI32`, `outL128`, `outR128`, `outL4096`, `outR4096`).

2. **`EchoStoneVoice` integration & pure-TS fallback (`packages/audio/src/echo-stones/voice.ts`)**:
   - Precomputes all 4 note `TptSvf` `(a1, a2, a3)` filter coefficients cleanly inside `trigger()` (eliminating `Math.tan`/`Math.pow` from WASM and keeping `.wasm` at `2,771 B`).
   - Renders `4,096`-frame chunks through the singleton WASM kernel when available and syncs scalar filter/oscillator/hum/RNG state back per `render()` call (`0` allocations), supporting interleaved dual voices, odd block lengths (`193`, `right === null` mono collapse), and seamless mid-stream WASM <-> TS toggling.
   - Falls back automatically to pure-TS DSP when `WebAssembly` is disallowed (`workerd`/CSP) or forced off in tests.

3. **Parity & Rule-9 verification (`packages/audio/src/echo-stones/wasm.test.ts`)**:
   - Verifies `<= 4,096 B`, `0` imports, `atob`-free decoder, and graceful `workerd`-style `WebAssembly` disallowance fallback.
   - Verifies Float32 parity `<= 1e-6` against pure-TS across all 4 timbres x 6 cadences with patina, panning, and `stop()` fadeout.
   - Verifies `5,000`-frame multi-chunk renders at `480 Hz`, `48 kHz`, and `96 kHz`, `193`-sample odd `right === null` mono blocks, interleaved dual voices, and mid-stream TS fallback switching.
   - Measures 128-frame stereo block CPU via `measureBudget` (`@arcward/perfkit`, Rule-9 `10x` ceiling `< 1.0 ms`, real budget `0.10 ms`).

## Measurements (Node, Mac)

- **Pre-edit pure-TS baseline (`echo-stones.test.ts`):**
  `[audio-echo-stones] EchoStoneVoice block(128): raw=23.03 us, norm=23.03 us (runner 1.00x, budget 100 us)`
- **Post-edit `echo-stones.test.ts` (WASM active):**
  `[audio-echo-stones] EchoStoneVoice block(128): raw=11.36 us, norm=11.36 us (runner 1.00x, budget 100 us)`
- **Post-edit ABBA WASM vs TS (`wasm.test.ts`):**
  `[echo-stones-wasm] block(128): WASM=11.98 us vs TS=22.92 us (1.91x), norm=11.98 us`
- **WASM binary footprint:** `2,771 bytes` (`<= 4,096 bytes`), `0` imports.

## Checks Verified After Final Edit

- `node packages/audio/src/echo-stones/wasm/build.ts --check` -> PASS (`2771 bytes`, matches `.wat`)
- `pnpm exec biome check packages/audio/src/echo-stones/voice.ts packages/audio/src/echo-stones/wasm.test.ts packages/audio/src/echo-stones/wasm` -> PASS (`Checked 5 files`, `0` warnings, `0` fixes)
- `pnpm --filter @arcward/audio typecheck` & `pnpm --filter @arcward/audio lint` -> PASS (`Checked 134 files`, `0` fixes)
- `pnpm --filter @arcward/audio test` -> PASS (**`41/41` test files, `211/211` tests** across Node + `chromium-isolated`, including `src/echo-stones/echo-stones.test.ts` `17/17`, `src/echo-stones/wasm.test.ts` `5/5`, and `src/echo-stones/player.browser.test.ts` `2/2`)
- `pnpm --filter @arcward/web typecheck` & `pnpm --filter @arcward/web lint` & `pnpm --filter @arcward/web build` -> PASS (`768 modules transformed`)
- `node tools/check/src/cli.ts` -> PASS
