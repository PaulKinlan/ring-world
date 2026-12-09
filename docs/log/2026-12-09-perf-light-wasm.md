# 2026-12-09 — `perf-light-wasm` (`#1599`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** `#1599`
- **Branch:** `antigravity/perf-1599-light-wasm`

## What I Did

1. Authored `packages/light/src/wasm/light-kernel.wat` -> compiled `packages/light/src/wasm/light-kernel.wasm` (**`4,052 B <= 4,096 B`**, zero external host imports, synchronous `new WebAssembly.Module`) + `packages/light/src/wasm/build.ts` & generated `bytes.ts`.
   - Implements bit-exact (`0-ULP` IEEE-754 parity via `Object.is`) FreeBSD msun / `@arcward/detmath` math (`k_sin`, `k_cos`, `medium` Cody-Waite `rempio2`, `datan`/`datan2_finite`, `fract`, `smoothstep`, and 32-bit `mix32` hashes + value-noise waves) inside WASM linear memory.
   - Provides single-call and SoA batch kernels across all three Arcward light schemes (`evalSquaresBatch`, `evalOrbitalBatch`, `evalArtificialState`, `evalArtificialBatch`), hoisting ring/time invariants outside batch loops.
2. Wired synchronous WASM + graceful pure-TS `workerd` fallback (`getLightWasmRuntime` catching unsupported environments, `setForceLightTsFallback`, zero circular imports, `0` edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, or `packages/light/src/index.ts`) across:
   - `packages/light/src/wasm/runtime.ts`
   - `packages/light/src/wasm/batch.ts` (`lightAtBatchInto` supporting arbitrary sample counts via `LIGHT_WASM_MAX_BATCH = 2048` chunks)
   - `packages/light/src/squares.ts` (`squaresLightInto` / `squaresLightIntoTs`)
   - `packages/light/src/orbital.ts` (`orbitalLightInto` / `orbitalLightIntoTs`)
   - `packages/light/src/artificial/artificial.ts` (`artificialSegmentMasksInto`, `artificialFlickerInto`, `artificialLightInto` / `artificialLightIntoTs`, `artificialPackUniforms`)
3. Added `packages/light/src/wasm/wasm.test.ts` verifying `.wasm` binary size (`<= 4,096 B`), `LIGHT_KERNEL_WASM_B64` equality, guarded `wat2wasm` `build.ts --check`, `0`-ULP bitwise parity across all 5 ring classes (`great`, `orbital`, `small`, `tuned`, `bishop`), both artificial kinds (`axis-line`, `track-sun`), repaired segment masks, `> 2,048` batch chunks, non-finite inputs, and Rule-9 `10x` constant budget checks.

## Verification & Measurements

- `node packages/light/src/wasm/build.ts --check`: PASS (`light-kernel.wasm: 4,052 B <= 4,096 B`, `0` imports, `WebAssembly.validate`)
- `pnpm biome check --write packages/light/src/`: PASS (`24/24`, `0` fixes)
- `pnpm --filter @arcward/light typecheck`: PASS
- `pnpm --filter @arcward/light test`: `6/6` files (`39/39` tests PASS, `1.59 s`)
  - `lightAtInto + lightUniforms` (existing scalar): `0.628 us -> 0.398 us/call` (`1.58x`)
  - `artificialLightInto + artificialPackUniforms` (existing scalar): `0.880 us -> 0.402 us/call` (`2.19x`)
  - `lightAtBatchInto` (`1,024` samples, `great` squares): `0.1634 ms` WASM vs `0.5802 ms` TS (`3.55x`, `Rule-9 < 5.0 ms`)
  - `lightAtBatchInto` (`1,024` samples, `track-sun` artificial): `0.1108 ms` WASM vs `0.7120 ms` TS (`6.43x`, `Rule-9 < 5.0 ms`)
  - `lightAtInto` (`1,024` scalar calls, `track-sun`): `0.3890 ms` WASM vs `0.7489 ms` TS (`1.93x`, `Rule-9 < 10.0 ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
