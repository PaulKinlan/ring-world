# 2026-12-09 — Perf WASM Audio DSP Kernel: biome-ambience

- **Agent:** `[antigravity gemini-4-neon-high]` (`ui-craft`)
- **Refs:** `#736`, `#2219`
- **Branch:** `antigravity/perf-wasm-audio-biome-ambience-kernel`

## What changed

- Added zero-import, static 1-page (`65,536 B`, `0` `memory.grow`) hand-written WAT/WASM DSP kernel in `packages/audio/src/biome-ambience/wasm/`:
  - `biome-ambience-kernel.wat` & compiled `biome-ambience-kernel.wasm` (**`3,644 B <= 4,096 B`**, `0` imports, exports `mem` & `renderBlock`) implementing all 5 procedural biome soundscape layers (coastal surf 2-pole LP + dual-phase surge LFO, forest canopy SVF bandpass, alpine ridge wind SVF, 2-slot stochastic frequency-gliding avian chirps + dual-carrier crickets, and 3-harmonic axial interior hum), soft-knee limiter (`0.68..0.90`), mono fold-down, tail settling, and denormal flushing.
  - `build.ts` (`--check` verified against `wat2wasm`) and generated `bytes.ts`.
  - `runtime.ts` with pure-JS `B64_LUT` decoder (`AudioWorkletGlobalScope`-safe, zero `atob`/`Buffer`), pre-sliced `outL128`/`outR128`/`outL4096`/`outR4096` zero-alloc views, and `1,024 B` `ArrayBuffer` pure-TS fallback when `WebAssembly` is unavailable or compilation fails.
- Wired minimal in-place hook in `packages/audio/src/biome-ambience/engine.ts` sharing `#v` linear-memory views with `#processChunkTs` so WASM and pure-TS paths are state-identical with zero per-block heap allocations (`0` edits to `public.ts`, `worklet.ts`, `types.ts`, or `packages/core`).
- Added `packages/audio/src/biome-ambience/wasm.test.ts` verifying binary invariants, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, `<= 1e-6` Float32 parity across `44.1 / 48 / 96 kHz` (all 5 layers, lockstep chirps, mono, `reducedMotion`, Option B window, airless decay, non-128 & `5,000`-frame chunking, mid-stream WASM <-> TS toggle, dual isolated engines), `WebAssembly === undefined` / throwing `Module` fallback, and Rule-9 `10x` `@arcward/perfkit` `measureBudget`.

## Verification

- `node packages/audio/src/biome-ambience/wasm/build.ts --check` — `3,644 B (<= 4,096 B)` PASS
- `pnpm exec biome check packages/audio/src/biome-ambience/` — `10/10` PASS
- `pnpm --filter @arcward/audio exec tsc --noEmit` — `0` errors
- `pnpm --filter @arcward/audio exec vitest run --project node src/biome-ambience/wasm.test.ts src/biome-ambience/biome-ambience.test.ts` — `2/2` files, `14/14` PASS (`wasm = 3.83–4.93 us` vs `ts = 12.23–17.02 us`, **`2.48x–4.45x`**, `norm = 0.00493 ms` vs `0.25 ms` budget)
- `pnpm --filter @arcward/audio exec vitest run --project node` — `58/58` files, `347/347` PASS
- `node tools/check/src/cli.ts` — `17/17` PASS
- `pnpm --filter @arcward/web build` — built cleanly (`928ms`)
