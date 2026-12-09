# 2026-12-09 — `perf(worldgen/life)`: Pass-2 habitat batch, radix sort, collision & instance WASM kernel (`Refs #736, #2376`)

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`player-controller` swarm worker)
- **Branch:** `antigravity/perf-wasm-worldgen-life-kernel` (from `origin/main` `cdbad88a`)
- **Scope (`owns`):** strictly `packages/worldgen/src/life/{wasm/{life-pass2-kernel.wat,life-pass2-kernel.wasm,build.ts,bytes.ts,runtime.ts,wasm.test.ts},placement/{density.ts,place.ts}}` + `docs/log/2026-12-09-perf-wasm-worldgen-life-kernel.md` (`0` edits to `packages/worldgen/src/index.ts`, `packages/core`, lockfile, or workflows).

## Profiling & Hot-Loop Findings
- Note: `packages/worldgen/src/life/` already contains WASM kernels in `placement/wasm/` (`placement-noise.wasm` 3,710 B, `placement-pass1.wasm` 3,082 B), `shapes/wasm/` (`frond-kernel.wasm` 3,130 B, `shapes-kernel.wasm` 4,001 B), and `tree-of-life/wasm/` (`assemblage-kernel.wasm` 685 B, `lineage-kernel.wasm` 4,091 B, `species-kernel.wasm` 3,626 B).
- Profiling dense tiles (`great-ring` `{ level: 2, ts: 1, tu: -4 }`, `453` placed trees, `1,423` Pass-1 survivors) showed Pass 1 (`scanSpeciesPass1` WASM) took `0.106 ms`, while Pass 2 (`sortOrder`, `evalCellTerrainProb` post-noise height/material/slope/affinity scoring, `isOutsideSingleCellGullyBand`, `isBlockedInCell`, and `emitInstance`) remained pure TypeScript (`~2.9-3.1 ms` combined with `placement-noise` WASM + `evalBuilderRowTerms`).

## What Was Built
1. **Zero-import synchronous WAT/WASM kernel (`packages/worldgen/src/life/wasm/life-pass2-kernel.wat` -> `4,093 B` `.wasm`, verified with `wat2wasm` + `build.ts --check`):**
   - `eval_species_habitat_batch(count, densityPerM2)`: evaluates up to `2,048` cells per chunk in WASM linear memory (`h`, `slope`, `uAbs`, `provWeight`, `provCover`, `coverNoiseFactor`, `clumpFactor`, `surfaceM` -> expected `trees/m^2`), sharing exact IEEE-754 f64 `classify_mat_factor`, `smoothstep`, `clamp`, wetness/affinity, and snowline arithmetic.
   - `sort_candidates(count)`: 8-pass non-recursive LSB counting radix sort (`candCell`, `candSpecies`, `candRank`, `count <= 8192`) matching `isLessRank` tie-breaking cleanly.
   - `reset_cell_heads`, `is_blocked_in_cell`, `emit_instance`: linked-list spatial collision filtering (`< 0.25 m^2`) + `xxHash32` `hash2` attribute derivation packing `Float32Array` 8-float `PlantTile` instances directly into WASM memory.
   - `eval_post_h`, `eval_dhds_upper`, `eval_final_accept`, `is_outside_gully_band`: Pass-2 suitability, `dhds` upper-bound culling, slope/material acceptance, and gully stencil fast rejection.
2. **Runtime & Wiring (`packages/worldgen/src/life/wasm/runtime.ts`, `placement/density.ts`, `placement/place.ts`):**
   - Synchronous `new WebAssembly.Module` compilation with graceful `null` fallback (`setLifePass2WasmEnabled` test seam and automatic pure-TS fallbacks in `density.ts` / `place.ts`).
   - Added `evalSpeciesHabitatBatch` export in `density.ts` and wired `life-pass2-kernel` into `evalCellTerrainProb` and `placePlants`.

## Verification & Measurements (post-final-edit)
- **WASM build & binary cap:** `node packages/worldgen/src/life/wasm/build.ts --check` -> `life-pass2-kernel.wasm: 4093 B (100% of 4096 B cap)`, `WebAssembly.Module.imports(mod).length === 0`.
- **Parity:**
  - `evalSpeciesHabitatBatch` (`2,500` cells x all `12` tree species = `30,000` evaluations including `NaN`, `-0`, `+Inf`, submerged, foundation band, snowline): `0`-ULP (`Object.is === true`).
  - `placePlants`: `Buffer.compare === 0` byte-identical `Float32Array` output vs retained TypeScript fallback across `great-ring`, `amber-hollow`, `small`, and all `15` golden tiles (`golden.test.ts` + `placement-wasm.test.ts`).
- **Performance (`@arcward/perfkit` `measureBudget`, `factor=1.00`):**
  - `evalSpeciesHabitatBatch(4096)`: `TS = 0.1125 ms` (`27.5 ns/cell`) -> `WASM = 0.0295 ms` (`7.2 ns/cell`) — **`3.82x` speedup** (Rule-9 10x CI ceiling `0.80 ms`).
  - `placePlants` (`great-ring` `{ ts: 1, tu: -4 }`, on top of existing `placement-pass1` + `placement-noise` WASM): `7.861 ms -> 7.497 ms` (`1.05x`).
- **Checks:** `npx biome check`, `pnpm --filter @arcward/worldgen typecheck`, `vitest run --project node src/life/`, `node tools/check/src/cli.ts`, `pnpm --filter @arcward/web build`.
