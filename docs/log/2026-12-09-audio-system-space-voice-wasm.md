# 2026-12-09 — `SystemSpaceVoice` WAT/WASM DSP Kernel (`Refs #736`)

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-audio-system-space-voice-wasm`
- **Issue:** `Refs #736` (AudioWorklet hot-path DSP acceleration, building on `#2071`)

## What changed

- **`packages/audio/src/system-space/wasm/system-space-kernel.wat` & `system-space-kernel.wasm` (`2,907 bytes <= 4,096 B`, `0` external WASM imports, exports `['mem', 'renderBlock']`):**
  - Hand-written synchronous WASM `f64` DSP synthesis kernel (`1` 64 KiB page) covering all 3 continuous buses (`cabin` airflow `TptSvf` bandpass + `68`/`102 Hz` hull resonance, `launch` magnetic rail carrier/pulse modulation, `plasma` atmospheric shock bandpass + rumble lowpass), 4-slot polyphonic one-shot events (`gate-jump`, `rim-launch`, `plasma-entry`, `dock-seal`), bit-exact `XorShift32` noise PRNG, quadrant-folded 13th-degree Taylor `sinTwoPi` / `cos` (`sinTwoPi(u + 0.25)`), binary-reduced `expNeg`, clamped `tanh` soft clip (`[-0.95, 0.95]`), mono/right-null collapse, and end-of-block denormal flushing (`1e-20`).
- **`packages/audio/src/system-space/wasm/{build,bytes,index}.ts`:**
  - `build.ts` compiles `.wat` via `wat2wasm`, validates the <= 4,096 B cap, emits `bytes.ts`, and supports `--check`.
  - `index.ts` provides a pure-JS `atob`-free base64 decoder (`decodeSystemSpaceWasmBase64`, safe in `AudioWorkletGlobalScope`), cached `outL128`/`outR128`/`stateF64View`/`stateI32View` views for zero heap allocations on standard 128-frame worklet blocks, `4,096`-frame chunking for oversized buffers, exact TypeScript parity fallback (`renderSystemSpaceBlockTs`), and `setForceSystemSpaceTsFallback`.
- **`packages/audio/src/system-space/voice.ts` & `packages/audio/src/system-space/wasm.test.ts` (`4/4` tests):**
  - Backed `SystemSpaceVoice` with flat `Float64Array` / `Int32Array` state mirrored across WASM and TS fallback so multi-instance interleaving and mid-stream fallback switches preserve sample parity; kept `system-space.test.ts`, `player.ts`, `cues.ts`, `public.ts`, and `packages/audio/src/index.ts` untouched.

## Measurements & Checks

- **Size & Imports:** `system-space-kernel.wasm` = **`2,907 bytes`** (`<= 4,096 B`), `0` WASM imports, `build.ts --check` PASS.
- **Float32 Parity:** `worstAbsDiff = 2.980e-8` (`<= 1e-6`) across continuous/all-4-event scenarios, `5,000`-frame chunking, mono & `right === null` collapse, `8 kHz`, interleaved dual voices, mid-stream WASM <-> TS toggles, and `atob`-free decoding.
- **ABBA Benchmark (`@arcward/perfkit` `measureBudget`, 128-frame stereo @ 48 kHz):**
  - Active + `gate-jump` event: **`WASM = 26.751 µs/blk` vs `TS = 69.944 µs/blk` (`2.61×`)** (`norm = 13.566 µs/blk`, budget `500 µs`, Rule-9 `10×` ceiling `5.0 ms/blk`).
  - Continuous buses (`cabin + launch + plasma`): **`WASM = 8.738 µs/blk` vs `TS = 24.534 µs/blk` (`2.81×`)**.
- **Checks PASS:**
  - `pnpm biome check packages/audio/src/system-space`: `13` files, `0` warnings / `0` errors.
  - `node tools/check/src/cli.ts`: **PASS**.
  - `pnpm turbo run typecheck lint --affected`: **`22/22` tasks PASS (`1.165 s`)**.
  - `pnpm --filter @arcward/audio exec vitest run --project node`: **`27/27` files, `173/173` tests PASS (`2.02 s`)**.
  - `pnpm --filter @arcward/web exec vitest run --project node`: **`121/121` files, `566/566` tests PASS (`7.88 s`)**.
  - `pnpm --filter @arcward/web build`: **PASS (`671 ms`)**.
