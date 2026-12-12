# Log — `terraced-garden-v1` zero-import `<= 4 KiB` WAT/WASM tile kernel

- **Date:** 2026-12-11
- **Agent:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-terraced-garden`
- **Tracking:** `Refs #736, #2219`

## What changed

- Added `packages/worldgen/src/generators/terraced-garden-wasm/`:
  - `terraced-garden-kernel.wat` / `terraced-garden-kernel.wasm` (**`2,779 B <= 4,096 B`**) / `bytes.ts`: zero-import, static 2-page (`128 KiB`, `0 memory.grow`, `OUT_MAT` ends at `90,241 <= 131,072 B`) WAT/WASM L0–L7 tile kernel evaluating `macroFbm` (`fbm2`), optional `localFbm` (`fbm2`), 8-tier agricultural terraces, stone risers, sunken orchard basins, axial + feeder irrigation canals with coping lips, `minH`/`maxH`, and 65×65 `Uint8Array` material IDs.
  - `build.ts`: deterministic `wat2wasm` builder + `--check` freshness verifier enforcing `<= 4,096 B` and `0` imports.
  - `runtime.ts`: synchronous lazy `WebAssembly.Module` + `WebAssembly.Instance` runtime with pure-TS LUT base64 decoder (`atob`/`Buffer`-free), per-column/row trig & feeder precomputation via `@arcward/detmath` `dsin`/`dcos` + `floorMod`, finite/period/wrap guards, integer bit-shift period bounds, and transparent fallback to pure TS.
  - `wasm.test.ts`: byte/page/import/`build.ts --check`/decoder guards, 0-ULP `Uint32Array` bit-exact height + exact material parity across `small`/`bishop`/`great` open rings (incl. coarse-probed canal bank sand, risers, orchards, & `s = 0 / C` seams), `islandThree` closed cylinders (incl. non-PoT L7 `ts = 2`), multi-ring isolation, buffer independence, missing-`WebAssembly` fallback, and Rule-9 `@arcward/perfkit` `measureBudget` check.
- Wired `evalTerracedGardenTileWasm(...)` into `packages/worldgen/src/generators/terraced-garden-v1.ts` inside `gardenGenerateTile`, retaining the full pure-TS fallback path unchanged.

## Measurements

- Binary size: `terraced-garden-kernel.wasm` = **`2,779 bytes`** (`<= 4,096 B` synchronous main-thread limit), `0` imports, static 2-page memory (`131,072 B`, `0 memory.grow`).
- `fjord-garden.test.ts`: `terraced-garden-v1 L0 tile: 0.16 ms` (normalised, down from `7.41 ms` pure TS).
- `terraced-garden-wasm/wasm.test.ts --repeats 5` (6 runs, `measureBudget`):
  - `wasm = 0.149–0.166 ms` (`normalisedMs = 0.149–0.166 ms`, `runnerFactor = 1.00`) vs `ts = 7.142–7.909 ms` (**`~45.5×–50.7×`**, real budget `20 ms`, Rule-9 10× cap `200 ms`).
- 0-ULP bit-exact `Float32Array` height parity and exact `Uint8Array` material parity verified across all probes (open rings + closed cylinders + L0/L2/L4/L6/L7).

## Checks

- `node --experimental-strip-types packages/worldgen/src/generators/terraced-garden-wasm/build.ts --check`: PASS (`2,779 bytes`)
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/terraced-garden-wasm/wasm.test.ts --repeats 5`: PASS (`4/4` × 6)
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/fjord-garden.test.ts`: PASS (`4/4`)
- `pnpm --filter @arcward/worldgen typecheck && pnpm --filter @arcward/worldgen lint`: PASS
- `pnpm check --browser=none`: recorded on PR / board after commit. Full `pnpm check` (incl. Chromium/WebGPU) queued for `[chromium-slot]`.
