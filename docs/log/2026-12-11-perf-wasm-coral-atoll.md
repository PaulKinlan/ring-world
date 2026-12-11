# Log — `coral-atoll-v1` zero-import `<= 4 KiB` WAT/WASM tile kernel

- **Date:** 2026-12-11
- **Agent:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-coral-atoll`
- **Tracking:** `Refs #736, #2219`

## What changed

- Added `packages/worldgen/src/generators/coral-atoll-wasm/`:
  - `coral-atoll-kernel.wat` / `coral-atoll-kernel.wasm` (**`3,370 B <= 4,096 B`**) / `bytes.ts`: zero-import, static 2-page (`128 KiB`, `0 memory.grow`, `OUT_MAT` ends at `91,009 <= 131,072 B`) WAT/WASM L0–L7 tile kernel evaluating `macroFbm` (`fbm2`), optional `detailFbm` (`fbm2`), exact Veltkamp-splitting `$dhypot` 3×3 periodic atoll cells (`CELL_TBL` cached across tiles on `(cellsS, builderBandPhase)` for `cellsS <= 24`, `cy in [-1..4]`), motu reef passes, central volcanic seamounts, cylinder cap lift, `minH`/`maxH`, and 65×65 `Uint8Array` material IDs.
  - `build.ts`: deterministic `wat2wasm` builder + `--check` freshness verifier enforcing `<= 4,096 B` and `0` imports.
  - `runtime.ts`: synchronous lazy `WebAssembly.Module` + `WebAssembly.Instance` runtime with pure-TS LUT base64 decoder (`atob`/`Buffer`-free), finite/period/wrap guards, integer bit-shift period bounds, and transparent fallback to pure TS.
  - `wasm.test.ts`: byte/page/import/`build.ts --check`/decoder guards, 0-ULP `Uint32Array` bit-exact height + exact material parity across `small`/`bishop`/`great` open rings (including coarse-probed motu reef sand/grass tiles & `s = 0 / C` seams), `islandThree` closed cylinders (including non-PoT L7 `ts = 2`), multi-ring isolation, buffer independence, missing-`WebAssembly` fallback, and Rule-9 `@arcward/perfkit` `measureBudget` check.
- Wired `evalCoralAtollTileWasm(...)` into `packages/worldgen/src/generators/coral-atoll-v1.ts` inside `atollGenerateTile`, retaining the full pure-TS fallback path unchanged.

## Measurements

- Binary size: `coral-atoll-kernel.wasm` = **`3,370 bytes`** (`<= 4,096 B` synchronous main-thread limit), `0` imports, static 2-page memory (`131,072 B`, `0 memory.grow`).
- `caldera-atoll.test.ts`: `coral-atoll-v1 L0 tile: 0.36–0.38 ms` (normalised, down from `7.92 ms` pure TS).
- `coral-atoll-wasm/wasm.test.ts --repeats 5` (6 runs, `measureBudget`):
  - `wasm = 0.383–0.676 ms` (`normalisedMs = 0.267–0.426 ms`, `runnerFactor = 1.33–2.23`) vs `ts = 14.089–20.668 ms` (**`~30.6×–36.8×`**, real budget `20 ms`, Rule-9 10× cap `200 ms`).
- 0-ULP bit-exact `Float32Array` height parity and exact `Uint8Array` material parity verified across all probes (open rings + closed cylinders + L0/L2/L4/L6/L7).

## Checks

- `node --experimental-strip-types packages/worldgen/src/generators/coral-atoll-wasm/build.ts --check`: PASS (`3,370 bytes`)
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/coral-atoll-wasm/wasm.test.ts --repeats 5`: PASS (`4/4` × 6)
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/caldera-atoll.test.ts`: PASS (`4/4`)
- `pnpm --filter @arcward/worldgen typecheck && pnpm --filter @arcward/worldgen lint`: PASS
- `pnpm check --browser=none`: recorded on PR / board after commit. Full `pnpm check` (incl. Chromium/WebGPU) queued for `[chromium-slot]`.
