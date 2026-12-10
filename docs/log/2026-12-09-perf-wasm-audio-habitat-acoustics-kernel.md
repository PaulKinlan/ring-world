# 2026-12-09 — WAT/WASM DSP Kernel for `@arcward/audio` `habitat-acoustics` (`#736`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-audio-habitat-acoustics-kernel` (off `0d5dcfc2`)
- **Scope:** `packages/audio/src/habitat-acoustics/wasm/` + minimal hot-path wiring in `packages/audio/src/habitat-acoustics/engine.ts`

## Summary of Changes

1. **Zero-import 1-page WAT/WASM DSP kernel (`packages/audio/src/habitat-acoustics/wasm/`):**
   - `habitat-acoustics-kernel.wat` -> `habitat-acoustics-kernel.wasm` (**`4,071 B <= 4,096 B`**) with **0 imports**, static 1-page memory `(memory (export "mem") 1 1)`, and zero `memory.grow` ops.
   - `bytes.ts` decodes embedded base64 bytes via pure-JS `Int16Array(128)` `B64_LUT` (no `atob`/`Buffer`, zero mutable module-level globals) into a clean `ArrayBuffer`.
   - `runtime.ts` synchronously instantiates `WebAssembly.Module` + `WebAssembly.Instance` with automatic fallback on unsupported/throwing/disabled environments and exports a zero-alloc `HabitatAcousticsKernelViews` handle over the shared 64 KiB buffer (`S`, `I`, `chirps`, `inL/R`, `outL/R`, and `fdnLines`).
   - `processBlock` executes smoothers, 3-pole pink noise, canopy rustle, procedural dual-slot birdsong chirps, twilight cicada chorus, Q-resonant high-altitude wind whistle, shoreline pebble/surf synthesis, and merges cleanly into unified register-cached `$runFdnPass` (4-channel Hadamard FDN + one-pole air absorption + soft-knee limiter + peak tracker).
   - `processCylinderTail` shares `$runFdnPass` with register-cached FDN indices and low-pass filters.
2. **Engine wiring (`packages/audio/src/habitat-acoustics/engine.ts`):**
   - Cached `#views` and dirty-target updates (`#targetsDirty`), using `subarray` `inL128/inR128/outL128/outR128` fast-path for 128-frame AudioWorklet quantums and zero heap allocations per `processBlock` / `processCylinderTail`.
   - Preserves bit-identical pure-TS fallback when WASM is unavailable or disabled.

## Verification & Measurements

- `node packages/audio/src/habitat-acoustics/wasm/build.ts --check`: `habitat-acoustics-kernel.wasm` = **`4,071 B`** (`<= 4,096 B`).
- `pnpm exec biome check --write packages/audio/src/habitat-acoustics/`: `Checked 10 files`, 0 fixes.
- `pnpm --filter @arcward/audio exec tsc --noEmit`: 0 errors.
- `pnpm --filter @arcward/audio exec vitest run --project node src/habitat-acoustics/`: `2/2` files, `12/12` passed (`<= 1e-6` Float32 parity across all 7 biomes, 44.1/48/96/192 kHz, FDN tail, `NaN`/subnormal safety, zero `Float32Array` allocations via `Proxy` trap, missing/throwing `WebAssembly` fallback).
  - `@arcward/perfkit` `measureBudget` (128-frame AudioWorklet quantum, `rounds=8, warmups=4`, `forest` active biome `aglM=320`):
    - **`processBlock`**: WASM = **`4.43 us`** (`0.00443 ms`) vs TS = **`13.00 us`** -> **`2.93x` speedup** (`79x` below `0.35 ms` budget).
    - **`processCylinderTail`**: WASM = **`1.40 us`** (`0.00140 ms`) vs TS = **`1.44 us`** -> **`1.03x` speedup** (`250x` below `0.35 ms` budget).
- `pnpm --filter @arcward/audio exec vitest run --project node`: **`58/58` files, `349/349` passed**.
- `node tools/check/src/cli.ts`: `17/17` repo checks passed.
- `pnpm --filter @arcward/tool-check test`: `10/10` files (`68/68` tests) passed.
- `pnpm --filter @arcward/web run build`: built cleanly (`1.37s`).

Completes `10/10` `@arcward/audio` DSP WASM engines.
