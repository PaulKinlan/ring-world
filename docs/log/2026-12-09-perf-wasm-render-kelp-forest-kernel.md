# Session log: WASM placement kernel for `kelp-forest` (#736, #3111 / #9112 Step 3)

- **Tool / Model:** Antigravity (`worldgen-terrain`, `[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/perf-wasm-render-kelp-forest-kernel`
- **Issue / Refs:** `Refs #736, #3111` (Swarm `#9112` Step 3)

## What was done

1. Added zero-import, static 1-page WebAssembly placement kernel `packages/render/src/kelp-forest/wasm/kelp-forest-kernel.wat` (`(memory (export "mem") 1 1)`, zero `memory.grow`), exporting `mem`, `prepKelpCandidates`, `buildKelpSlots`, and `packKelpInstances`:
   - `prepKelpCandidates()` sweeps the concentric Chebyshev coastal shelf rings (`0..radiusCells <= 7`, `<= 225` cells), evaluates `hashU32`/`mixHashU32`/`hashUnit`, filters `uLimit` and O'Neill Option B window strips (`$isKelpInWindow` matching `isKelpInOneillWindow`), and writes `(worldS, worldU, canopyR, h0, h1, h2)` into linear memory.
   - `buildKelpSlots(slotCount)` materializes `topZ`, `frondHalfWidthM`, `yawRad`, `phase01`, `swayAmpM`, and `amberTint` for surviving `[-14 m, -2 m]` seabed probes (`<= 96` clusters) directly into static SoA linear memory.
   - `packKelpInstances()` wraps delta `s` and packs 12 `f32` attributes per cluster into `outPacked[96 * 12]`.
2. Added `packages/render/src/kelp-forest/wasm/build.ts` (`--check` verified against `wat2wasm`), committed compiled `kelp-forest-kernel.wasm` (**1,856 B** <= 4,096 B), and generated `bytes.ts`.
3. Added `packages/render/src/kelp-forest/wasm/index.ts` using pure-JS `Int16Array(128)` `B64_LUT` (`0` `atob`/`Buffer`), lazy synchronous `WebAssembly.Module` + 1-page `WebAssembly.Instance`, `activeTag`/`activeGen` multi-cache tracking, and `setForceKelpForestTsFallback()` / `resetKelpForestWasmForTests()`.
4. Added minimal hook in `packages/render/src/kelp-forest/placement.ts` (`0` edits to `pass.ts`, `*.wgsl`, `index.ts`, or `packages/core`), preserving transparent pure-TS fallback, exact injectable bathymetry `sampler` call counts (`probes`), `cache.slots` synchronization on rebuilds, and zero per-frame heap allocations.
5. Added `packages/render/src/kelp-forest/wasm.test.ts` verifying binary budget/imports/static 1-page memory/`atob`+`Buffer`-free decoding/`--check`, bounds clamping, `WebAssembly === undefined` & throwing-`Module` TS fallback, `0`-ULP `Uint32Array` & `Object.is` slot parity across seam wraps, Option B (`bands: 3` & `6`), `NaN` holes, buffer caps, interleaved caches, mid-stream TS toggle, and Rule-9 `@arcward/perfkit` `measureBudget`.

## Measurements (verified after final edit)

- `kelp-forest-kernel.wasm`: **1,856 B** (`<= 4,096 B` cap, `0` WASM imports, static 1 page = `65,536 B`).
- `node packages/render/src/kelp-forest/wasm/build.ts --check`: PASS (`OK: kelp-forest-kernel.wasm (1856 B <= 4096 B) and bytes.ts match kelp-forest-kernel.wat`).
- `pnpm exec biome check` (`5` files): PASS (`0` errors).
- `pnpm --filter @arcward/render run typecheck` (`tsc --noEmit -p tsconfig.json`): PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/kelp-forest/`: **2/2 files passed, 11/11 tests passed**:
  - `wasm.test.ts`: `0`-ULP `Uint32Array` + `Object.is` parity across all suites (`warm` + `cold`), `@arcward/perfkit` `measureBudget`: warm WASM **`0.0005 ms`** raw (`0.0005 ms` norm) vs TS `0.0025 ms` (**5.45x**, real budget `< 0.05 ms` / Rule-9 CI guard `0.5 ms`); cold rebuild WASM `0.0095 ms` raw (`0.0095 ms` norm) vs TS `0.0263 ms` (**2.77x**, real budget `< 0.5 ms` / Rule-9 CI guard `5.0 ms`).
  - `pass.test.ts`: `packKelpForestInto warm normalised=0.0022 ms` (down from `0.0108 ms` TS baseline).
- `pnpm --filter @arcward/render exec vitest run --project node`: **259/259 files passed, 1589/1589 tests passed**.
- `pnpm --filter @arcward/tool-check test`: **10/10 files passed, 68/68 tests passed**.
- `pnpm --filter @arcward/web run build`: PASS (`built in 1.06s`).
- `#8544` IP word-boundary grep across `packages/render/src/kelp-forest/`: `IP_CHECK_CLEAN`.
