# 2026-12-09 — perf-worldgen-overview-preview-wasm (`#1587`)

- **Tool & model:** `[antigravity gemini-flash-next]` (`render-sky` worker)
- **Issue:** `#1587` (`perf(worldgen): accelerate overview/preview inland-water accumulation & band stamping with zero-import WAT/WASM`)
- **Branch:** `antigravity/perf-worldgen-overview-preview-wasm`

## What I did

1. Added a zero-import, `<= 4,096 B` synchronous WAT/WASM kernel under `packages/worldgen/src/overview/preview/wasm/`:
   - `inland-water-kernel.wat` (`1,271 B` compiled via `wat2wasm`):
     - `accumulatePackedNetwork`: reads the binary packed water network buffer directly (`flags`, `levelM`, `widthM`, `lakeIdx`, `lakeAt` with `PACKED_LAKE_BYTES = 32`, `PACKED_LAKE_FLAGS_OFFSET = 28`, `LAKE_EPHEMERAL = 4`) and stamps cell coverage & minimum surface level into epoch-tracked resident `OverviewInlandWater` arrays, recording touched overview row bounds `[minRow, maxRow]` without per-province whole-map zeroing.
     - `applyInlandWaterBand`: performs linear `coverM2 >= need` threshold stamping across a horizontal `OverviewData` band slice, preserving existing coarse sea texels (`alpha === 255`) and updating `albedo`, `heights`, and `stamped` bitflags in place.
   - `build.ts` + `bytes.ts` + `inland-water-kernel.wasm`: deterministic `wat2wasm` build & `--check` verifier embedding `OVERVIEW_INLAND_WATER_KERNEL_WASM_B64`.
   - `index.ts`: lazy synchronous `new WebAssembly.Module` instantiation with resident `OverviewInlandWater` buffer sync, dynamic memory growth, `markInlandWaterDirtyFromJs()` synchronization when mixed with JS `addNetworkToOverview()`, and pure-TS fallback (`workerd` / test toggle `setInlandWaterWasmFallbackForTest`).
   - `wasm.test.ts`: checks `< 4,096 B` & zero-import compilation, bit-exact parity against pure TS across all `300` packed bishop provinces, Great Ring / partial `dirtyRows` band stamping with coarse sea preservation (`alpha === 255`), JS+WASM interleaved mutations, and Rule-9 `measureBudget` performance limits (`< 5 * 10 ms` 10x CI ceilings).
2. Wired `accumulatePackedNetworkWasm`, `applyInlandWaterBandWasm`, and `markInlandWaterDirtyFromJs` into `packages/worldgen/src/overview/inland-water.ts` with zero edits to `overview/wasm/**`, `overview/plants/**`, `packages/core`, `pnpm-lock.yaml`, `packages/worldgen/package.json`, `packages/worldgen/src/index.ts`, or `golden/**`.

## Verification & measurements

All checks run on final state after the `LAKE_EPHEMERAL = 4` fix:

- `node packages/worldgen/src/overview/preview/wasm/build.ts --check`: `inland-water-kernel.wasm: 1271 bytes (<= 4096)` PASS
- `pnpm biome check --write packages/worldgen/src/overview/inland-water.ts packages/worldgen/src/overview/preview/`: `5/5` files clean
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/overview/inland-water.test.ts src/overview/preview/wasm/wasm.test.ts src/overview/overview.test.ts`: `3/3` test files, `19/19` tests PASS
  - `worldgen overview/inland-water addPacked(64)`: **`1.5740 ms` WASM vs `8.3712 ms` TS (`5.32x` faster)**
  - `worldgen overview/inland-water applyInlandWater(16384x32)`: **`0.7538 ms` WASM vs `1.1435 ms` TS (`1.52x` faster)**
- `pnpm --filter @arcward/worldgen exec vitest run --project node`: **`52` passed | `1` skipped (`53` files), `284` passed | `1` skipped (`285` tests)** (`src/overview/picture.test.ts` skipped)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `pnpm turbo run typecheck lint --affected`: `6/6` tasks successful
- `pnpm --filter @arcward/web build`: `✓ built in 1.47s`
