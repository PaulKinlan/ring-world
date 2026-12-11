# Log — `mesa-buttes-v1` zero-import `<= 4 KiB` WAT/WASM tile kernel

- **Date:** 2026-12-11
- **Agent:** `[antigravity auto]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-wasm-mesa-buttes`
- **Tracking:** `Refs #736, #2219`

## What changed

- Added `packages/worldgen/src/generators/mesa-buttes-wasm/`:
  - `mesa-buttes-kernel.wat` / `mesa-buttes-kernel.wasm` (**`3,767 B <= 4,096 B`**) / `bytes.ts`: zero-import, static 2-page (`128 KiB`, `0 memory.grow`, `OUT_MAT` ends at `125,697 <= 131,072 B`) WAT/WASM L0–L7 tile kernel evaluating `macroFbm` (`fbm2`), optional `localFbm` (`fbm2`), fused 1-octave `broadFbm` + `broadRidge` into `BUF_C` (`mesaField = (broadFbm * 0.5 + 0.5) * 0.62 + broadRidge * 0.38`), bit-exact fdlibm `$dcosSmall` (Cody-Waite `rempio2Medium` + fast quadrant reduction + `$kernelSin`/`$kernelCos` matching `@arcward/detmath` `dcos` bit-for-bit on `|x| <= 8.0`), winding arroyos, stratified sandstone mesas & caprock tiers, sunken emerald oases, `minH`/`maxH`, and 65×65 `Uint8Array` material IDs.
  - `build.ts`: deterministic `wat2wasm` builder + `--check` freshness verifier enforcing `<= 4,096 B` and `0` imports.
  - `runtime.ts`: synchronous lazy `WebAssembly.Module` + `WebAssembly.Instance` runtime with pure-TS LUT base64 decoder (`atob`/`Buffer`-free), per-column trig precomputation via `@arcward/detmath` `dsin`/`dcos`, finite/period/wrap/i32-range guards, integer bit-shift period bounds, and transparent fallback to pure TS.
  - `wasm.test.ts`: byte/page/import/`build.ts --check`/decoder guards, 0-ULP `Uint32Array` bit-exact height + exact material parity across `small`/`bishop`/`great` open rings (incl. coarse-probed arroyo oasis water/grass & sandstone mesa rock tiles & `s = 0 / C` seams), `islandThree` closed cylinders (incl. non-PoT L7 `ts = 2`), multi-ring isolation, buffer independence, missing-`WebAssembly` fallback, and Rule-9 `@arcward/perfkit` `measureBudget` check.
- Wired `evalMesaButtesTileWasm(...)` into `packages/worldgen/src/generators/mesa-buttes-v1.ts` inside `mesaGenerateTile`, retaining the full pure-TS fallback path unchanged.

## Measurements

- Binary size: `mesa-buttes-kernel.wasm` = **`3,767 bytes`** (`<= 4,096 B` synchronous main-thread limit), `0` imports, static 2-page memory (`131,072 B`, `0 memory.grow`).
- `mesa-basalt.test.ts`: `mesa-buttes-v1 L0 tile: 0.25 ms` (normalised, down from `7.18 ms` pure TS).
- `mesa-buttes-wasm/wasm.test.ts --repeats 5` (6 runs, `measureBudget`):
  - `wasm = 0.265–0.324 ms` (`normalisedMs = 0.172–0.324 ms`, `runnerFactor = 1.00–1.63`) vs `ts = 8.469–9.166 ms` (**`~27.8×–33.4×`**, real budget `20 ms`, Rule-9 10× cap `200 ms`).
- 0-ULP bit-exact `Float32Array` height parity and exact `Uint8Array` material parity verified across all probes (open rings + closed cylinders + L0/L2/L4/L6/L7).

## Checks

- `node --experimental-strip-types packages/worldgen/src/generators/mesa-buttes-wasm/build.ts --check`: PASS (`3,767 bytes`)
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/mesa-buttes-wasm/wasm.test.ts --repeats 5`: PASS (`4/4` × 6)
- `pnpm --filter @arcward/worldgen exec vitest run src/generators/mesa-basalt.test.ts`: PASS (`3/3`)
- `pnpm --filter @arcward/worldgen typecheck && pnpm --filter @arcward/worldgen lint`: PASS
- `pnpm check --browser=none`: recorded on PR / board after commit. Full `pnpm check` (incl. Chromium/WebGPU) queued for `[chromium-slot]`.
