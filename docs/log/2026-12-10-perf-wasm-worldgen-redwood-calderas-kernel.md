# 2026-12-10 — Redwood Calderas (`redwood-calderas-v1`) <=4 KB Zero-Import WAT/WASM L0 Tile Kernel (`26/26` — 100% WASM!)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/perf-wasm-worldgen-redwood-calderas-kernel`
- **Scope:** Strictly `packages/worldgen/src/generators/redwood-calderas-wasm/**`, `packages/worldgen/src/generators/redwood-calderas-v1.ts`, and this session log (zero edits to `packages/core`, `registry.ts`, `index.ts`, or `pnpm-lock.yaml`).

## What was done
- Hand-wrote a zero-import, static 2-page (`128 KiB`, `0` `memory.grow`) WAT/WASM L0 tile kernel `packages/worldgen/src/generators/redwood-calderas-wasm/redwood-calderas-kernel.wat` compiling to **`3,611 B <= 4,096 B`** via `build.ts` (`wat2wasm`), completing **26/26 (100%!)** WAT/WASM L0 tile acceleration across every built-in pluggable world generator in `@arcward/worldgen`!
- Implemented exact Veltkamp-splitting `$dhypot` in WAT matching `@arcward/detmath`'s `dhypot` bit-for-bit, separable 67×67 `macroFbm` (`BUF_A`), `detail` (`BUF_B`), `gullyRidge` (`BUF_C`, leaving `COL_PREP` populated for `cx`), inline 1-octave `floorFbm` reusing `COL_PREP`, in-place `f32` height storage (`12544`), `65×65` material classification (`120448`), and full O'Neill Option B `3L+3W` glazing, mullion-rib, and land-shoulder blending (`COL_OPTB_VAL` + `COL_OPTB_FLAGS`).
- Built `runtime.ts` with a pure-JS LUT base64 decoder (`0` `atob`/`Buffer`), lazy synchronous `new WebAssembly.Module` compilation, and transparent fallback to pure TS on invalid/unsupported parameters.
- Wired `evalRedwoodCalderasTileWasm` into `packages/worldgen/src/generators/redwood-calderas-v1.ts` preserving `ringKey: ctx.ringKey` and exact `TileData` shape.
- Added comprehensive differential parity, static budget, Option A & Option B `3L+3W` cylinder (incl. non-PoT `L7 ts=2`), buffer-independence, and Rule-9 `measureBudget` tests in `packages/worldgen/src/generators/redwood-calderas-wasm/wasm.test.ts`.

## Verification & Measurements
- `node packages/worldgen/src/generators/redwood-calderas-wasm/build.ts --check`: **PASS (`3,611 B <= 4,096 B`, 0 imports, static 2 pages)**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/worldgen/src/generators/redwood-calderas-wasm packages/worldgen/src/generators/redwood-calderas-v1.ts`: **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/worldgen/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/worldgen --project node src/generators/redwood-calderas-wasm/wasm.test.ts src/generators/fjords-redwood.test.ts src/generators/nonpot-coarse-lod.test.ts`: **3/3 files, 34/34 PASS (`3.13 s`)**
  - **0-ULP bit-for-bit (`Object.is`) parity** across `small`, `bishop`, `great`, `s = 0 / C` seams, LODs `L0/L3/L6/L10`, and Option A & Option B `3L+3W` cylinders (incl. non-PoT `L7 ts=2`).
  - **L0 tile (`@arcward/perfkit` `measureBudget`, `7` rounds, `2` warmups):** `wasm = 0.273 ms` (`normalisedMs = 0.273 ms`, `runnerFactor = 1.00`) vs `ts = 5.468 ms` (**`~20.1x` speedup**, well under the `2 ms` real budget / `20 ms` Rule-9 10× cap).
