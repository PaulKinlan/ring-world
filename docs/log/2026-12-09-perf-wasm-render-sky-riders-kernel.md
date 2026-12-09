# 2026-12-09 — Zero-Import WAT/WASM Kernel for `sky-riders/placement.ts`

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-terrain`)
- **Branch:** `antigravity/perf-wasm-render-sky-riders-kernel`
- **Issue:** `Refs #736`

## Summary
- **`packages/render/src/sky-riders/wasm/sky-riders-kernel.wat` & `sky-riders-kernel.wasm`:** Hand-written **`4,081 B`** (`<= 4,096 B`), **`0` WASM imports**, static `1`-page (`65,536 B`) linear memory (`0` `memory.grow`) accelerating `packSkyRidersInto` (`gather_patrol_candidates` + `pack_patrol_craft_range`).
  - Mirrors sector grid scan, PRNG hashing, O'Neill Option B window-strip exclusion (`isOneillWindowStrip`), `deltaAlong`, Cody-Waite `sincos` & range-reduced `atan2`, elliptic patrol loops, analytic bank roll/pitch, 3-to-5-craft V-formation echelon packing, and `PATROL_LIVERIES` IEEE-754 output with zero per-call heap allocations.
- **`packages/render/src/sky-riders/wasm/{build.ts,bytes.ts,runtime.ts}`:** `wat2wasm` builder with `<= 4,096 B` + `0`-import enforcement and `resolveWat2Wasm() !== null`-guarded `--check`; pure-JS `B64_LUT` `atob`-free decode; `tryPackSkyRidersWasm` batching `5` craft/patrol for exact `groundSampler` call parity and falling back cleanly to `packSkyRidersTsInto` when `WebAssembly === undefined` or inputs exceed `|patrolTimeS| <= 1e7`.
- **`packages/render/src/sky-riders/placement.ts`:** Minimal hook dispatching `packSkyRidersInto` -> `tryPackSkyRidersWasm` with `packSkyRidersTsInto` reference fallback (`0` edits to `pass.ts`, `*.wgsl`, `index.ts`, `public.ts`, or `packages/core`).
- **`packages/render/src/sky-riders/wasm/wasm.test.ts`:** Binary cap & `--check`, `0`-ULP `Uint32Array` bitwise parity + exact `groundSampler` call parity (Open Ringworld, wrap seam `s = 0 / C`, 17-craft truncation, Great Ringworld `942,477,796,076 m`, O'Neill Option A & Option B `bands: 6` / `3`, `reducedMotion`, `NaN` terrain), hostile/fallback coverage, and Rule-9 `measureBudget`.

## Verification
- `node packages/render/src/sky-riders/wasm/build.ts --check`: **PASS (`4,081 B <= 4,096 B`, `0` imports)**
- `pnpm exec biome check packages/render/src/sky-riders/placement.ts packages/render/src/sky-riders/wasm/`: **0 issues**
- `pnpm --filter @arcward/render exec tsc --noEmit`: **0 errors**
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-riders/`: **2/2 files, 9/9 PASS**
  - `[sky-riders-wasm] packSkyRidersInto (37 craft): wasm=0.0051 ms (raw=0.0051 ms) vs ts=0.0351 ms (runnerFactor=1.00)`
- `node tools/check/src/cli.ts`: **all 16/16 repo checks PASS** (`wasm-budget`, `test-hygiene`, etc.)
- `pnpm --filter @arcward/web build`: **PASS (`5.45 s`, 1,621 modules)**
