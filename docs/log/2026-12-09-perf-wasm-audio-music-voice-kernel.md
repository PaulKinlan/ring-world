# Audio AmbientMusicVoice WAT/WASM DSP Kernel

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`light`)
- **Branch:** `antigravity/perf-wasm-audio-music-voice-kernel` (from `origin/main@6d2d0314`, `Refs #736`)
- **Scope:** `packages/audio/src/music/wasm/{build.ts,bytes.ts,index.ts,music-kernel.wasm,music-kernel.wat}`, `packages/audio/src/music/{voice.ts,wasm.test.ts}`

## Summary of Changes

1. **Zero-Import `<= 4,096 B` WAT/WASM DSP Kernel (`music-kernel.wat` -> `music-kernel.wasm` = `2,169 B`)**
   - Hand-wrote a self-contained 1-page (`65,536 B`) zero-import WAT synthesis kernel (`packages/audio/src/music/wasm/music-kernel.wat`) with compiled binary `music-kernel.wasm` (`2,169` bytes `<= 4,096 B`) and `bytes.ts` base64 embedding generated via `packages/audio/src/music/wasm/build.ts` (`wat2wasm` + `WebAssembly.validate`, `--check` verified `Buffer.compare === 0`).
   - Accelerates the full per-sample `AmbientMusicVoice.render(left, right)` synthesis loop (`renderBlock`): 5 smoothed control slews, attack/hold/dissolve envelope state machine, breath & drift LFOs, 6-partial harmonic pad synthesis with 2nd-harmonic saturation & eclipse shimmer scaling, 8-slot sparse motif voices (delay, linear attack, exponential decay with denormal flush, dual fundamental + overtone oscillators), daylight/eclipse/enclosure-modulated one-pole lowpass filter, `softLimit` ceiling knee (`0.36..0.52`), optional mono fold-down, and denormal-flushed `f32` stereo output.

2. **Zero-Allocation Shared State Views & Pure-TS Fallback (`wasm/index.ts`, `voice.ts`)**
   - `AmbientMusicVoice` (`packages/audio/src/music/voice.ts`) lazily compiles & caches `WebAssembly.Module` once (`getMusicWasmModule`) and instantiates per-voice `WebAssembly.Instance` views directly over `wasm.mem.buffer` (zero per-block heap allocations, zero array copying before/after `renderBlock`, `outL128`/`outR128` `.set()` for `128`-frame AudioWorklet blocks, chunked `<= 4,096`-frame loop for large buffers).
   - Automatically falls back to `createMusicFallbackStateViews()` + identical pure-TS DSP synthesis when WebAssembly is disabled (`setMusicWasmDisabledForTest(true)`) or unavailable (`workerd`).

3. **Parity, Lifecycle, & Budget Tests (`packages/audio/src/music/wasm.test.ts`)**
   - Verified `music-kernel.wasm` (`2,169 B <= 4,096 B`), `WebAssembly.validate`, `Buffer.compare === 0` vs `bytes.ts`, `wat2wasm --check`, zero imports, fallback toggle, shared `left === right` buffer parity, dissolve-to-idle silence, and `maxAbsDiff < 1e-5` across star classes (`red`, `yellow`, `white`, `blue`, `binary`), all 5 bloom kinds, sample rates (`44.1k`/`48k`/`96k`/`192k`), `softLimit` saturation, `eclipse`, and `mono`.

## Measurements (`@arcward/audio` `measureBudget`, Node)

- **`AmbientMusicVoice` 128-frame active bloom (`music.test.ts`):** `0.03860 ms` (TS baseline) -> `0.00976 ms` (WASM)
- **`375 x 128`-frame blocks (1s @ `48 kHz`, `wasm.test.ts`):** `WASM = 6.135 ms` vs `TS = 19.416 ms` (**`3.17x` speedup**, well below `8.0 ms` budget / `80.0 ms` Rule-9 10x cap)
- **`48,000`-frame single block (`wasm.test.ts`):** `WASM = 6.235 ms` vs `TS = 19.680 ms` (**`3.16x` speedup**)
- **Maximum sample difference (`wasm.test.ts` across all parity scenarios):** `globalMaxDiff = 7.451e-9` (`< 1e-5`)

## Verification

- `node packages/audio/src/music/wasm/build.ts --check` -> PASS (`2169 bytes <= 4096`)
- `pnpm exec biome check --write packages/audio/src/music/ docs/log/2026-12-09-perf-wasm-audio-music-voice-kernel.md` -> PASS
- `pnpm --filter @arcward/audio exec tsc --noEmit` -> PASS
- `pnpm --filter @arcward/audio exec vitest run src/music/` -> PASS (`2/2` files, `10/10` tests)
- `node tools/check/src/cli.ts` -> PASS
- `pnpm --filter @arcward/web build` -> PASS
