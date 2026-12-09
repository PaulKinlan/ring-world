# 2026-12-09 — `@arcward/render/chord-arc` Synchronous Zero-Import WASM Kernel

- **Agent / Model:** Antigravity (`player-controller`, model `auto`)
- **Branch:** `antigravity/perf-wasm-render-chord-arc-kernel` (`Refs #736`)
- **Owned files:**
  - `packages/render/src/chord-arc/wasm/arc-kernel.wat`
  - `packages/render/src/chord-arc/wasm/arc-kernel.wasm`
  - `packages/render/src/chord-arc/wasm/build.ts`
  - `packages/render/src/chord-arc/wasm/bytes.ts`
  - `packages/render/src/chord-arc/wasm/runtime.ts`
  - `packages/render/src/chord-arc/wasm/wasm.test.ts`
  - `packages/render/src/chord-arc/arc.ts`
  - `docs/log/2026-12-09-perf-wasm-render-chord-arc-kernel.md`

## What changed

1. **Hand-written zero-import WAT/WASM kernel (`packages/render/src/chord-arc/wasm/arc-kernel.wat`):**
   - Compiled via `wat2wasm` (`packages/render/src/chord-arc/wasm/build.ts`) to **`4,073 bytes`** (`<= 4,096 B` synchronous compilation limit).
   - **Zero WebAssembly imports** (`WebAssembly.Module.imports(mod).length === 0`, enforced in `build.ts`) and **static 1-page linear memory** (`65,536 B`, `0` `memory.grow`).
   - Implements deterministic float64/float32 math:
     - Exact bit-level IEEE-754 `$fmod` and `@arcward/core`-identical `$deltaPosS` (including exact antipode `<= -C/2` vs `< -tiles/2` inequalities and `-0 -> +0` normalization).
     - Overflow/underflow-safe `$hypot3` (single-pass segment length caching so each ribbon segment length is computed once instead of twice), degree-15 `$log10` for dash count, and fdlibm 4-chunk Cody-Waite `$sin` + cancellation-free `$sincSafe` matching `CYLINDER_MATH_WGSL`.
     - `packChordArc` downsampling up to `512` samples to `<= 64` valid points and packing Mode 0 ribbon segments, Mode 1 apex beacon, Mode 2 landing target ring, and all `16` uniform floats directly into `Float32Array` storage/uniform slices (`0`-ULP bit-exact `Object.is` parity vs pure TS).
     - `evalCylinderFramesBatch` evaluating camera-relative inner-cylinder positions (`cylinderCamRelPos`) and rotated tangent-frame normals (`cylinderRotateNormal`) in `512`-element chunks.

2. **Universal synchronous runtime & fallback (`packages/render/src/chord-arc/wasm/runtime.ts`):**
   - Pure-JS `B64_LUT` `atob`-free base64 decoder (`decodeChordArcKernelBase64`), synchronous `WebAssembly.Module` / `Instance` initialization, automatic pure-TS fallback when `WebAssembly === undefined` or synchronous compilation is blocked, plus `setForceChordArcTsFallback` / `isChordArcWasmActive` hooks.

3. **Wired `@arcward/render/chord-arc` (`packages/render/src/chord-arc/arc.ts`):**
   - Preserved all existing exports and wired `packChordArcInto` through `arc-kernel.wasm` with `packChordArcIntoTs` retained as the pure-TS reference and automatic fallback (`circumferenceM < 1e-290` or WASM unavailable).
   - Added zero-object SoA batch trajectory packer (`packChordArcSoAInto` / `packChordArcSoAIntoTs`) and cancellation-free inner-cylinder batch frame evaluator (`evalChordArcCylinderFramesBatch` / `evalChordArcCylinderFramesBatchTs`) with automatic per-chunk TS fallback when `|ds / R| >= 1e9`.

## Verification & measurements

- `node packages/render/src/chord-arc/wasm/build.ts --check`: **PASS** (`arc-kernel.wasm: 4073 bytes (<= 4096)`).
- `pnpm exec biome check packages/render/src/chord-arc/`: **PASS** (`0` warnings, `0` errors).
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS** (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/chord-arc/`: **PASS** (`12/12` tests across `pass.test.ts` `5/5` + `wasm.test.ts` `7/7`).
- **Parity verified:** bit-exact (`Object.is`) `Float32Array` uniform & storage equality across all `@arcward/ringspec` ring & O'Neill cylinder presets plus `1000 m` / `100.5 m` circumferences, `s = 0 / C` seam wraps, antipode `-C/2`, all 4 flight phases, `3 / 64 / 100 / 700` point downsampling, `-0`, `NaN`/`Infinity`, sparse invalid points + `NaN` `tNorm` index preservation, overflowing explicit apex/target markers, `1e308` span clamp, degenerate `< 1e-3 m` segments, subnormal `C = 1e-310` fallback, `atob = undefined`, `WebAssembly = undefined` cold import, and `640`-point multi-chunk cylinder frames (`<= 1e-12` relative tolerance).
- **Performance (`@arcward/perfkit` `measureBudget`, `rounds: 5, warmups: 2, pauseMs: 0`, `runnerFactor = 1.00`):**
  - `packChordArcInto` (`2,000 x 64` pts): WASM **`2.98 ms`** (`normalisedMs = 2.98 ms`, `1.49 us/arc`, Rule-9 10x CI cap `200 ms` for `20 ms` real budget) vs pure TS **`6.72 ms`** (**`2.25x`** speedup).
  - `packChordArcSoAInto` (`2,000 x 256` pts): WASM **`2.43 ms`** (`normalisedMs = 2.43 ms`, `1.22 us/arc`, Rule-9 10x CI cap `200 ms` for `20 ms` real budget) vs pure TS **`6.44 ms`** (**`2.65x`** speedup).
  - `evalChordArcCylinderFramesBatch` (`400 x 512 = 204,800` frames): WASM **`1.96 ms`** (`normalisedMs = 1.96 ms`, `9.57 ns/point`, Rule-9 10x CI cap `200 ms` for `20 ms` real budget) vs pure TS **`6.55 ms`** (**`3.34x`** speedup).
- `node tools/check/src/cli.ts` & `pnpm --filter @arcward/web build`: verified green before push.
