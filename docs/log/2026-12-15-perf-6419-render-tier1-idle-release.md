# 2026-12-15: Tier-1 & Tier-1B Render WASM Idle-Instance Release (`#6419`)

Author: `[antigravity render-terrain]`  
Issue: `#6419` (parent: `#5374`)

## Summary

Added a shared bounded idle-instance disposal helper (`packages/render/src/wasm-idle.ts`) and wired automatic `.unref?.()` idle timers into `11` Tier-1 / Tier-1B cold, startup, diagnostic, edit, and tile-upload WASM runtimes across `packages/render/src/**` (leaving all `5` 60 Hz hot kernels `models/cull-pack`, `terrain/select`, `trees`, `fauna`, and `shadows/cascades` continuously warm and leaving `frame/**`, `resolve/**`, and `craft-slipstream/**` untouched):

- **Tier 1 (`1,000 ms` idle release; `WebAssembly.Module` stays cached):**
  - `packages/render/src/sky/wasm.ts`: `disposeSkyOverviewWasmInstance()` + cached `WebAssembly.Module` (`1 -> 17 pg` on `2048x64` stand-in, `1 -> 76 pg` / `4.75 MiB` on `16384x32` overview downsample; `0` per-frame calls).
  - `packages/render/src/building/wasm.ts`: `disposeBuildingWasmInstance()` (`16 pg = 1.00 MiB`, resets timer on active `packBuildingBatchWithWasm` calls).
  - `packages/render/src/atmosphere/wasm/index.ts`: `disposeAtmosLutWasmInstance()` (`12 pg = 0.75 MiB`).
  - `packages/render/src/atmosphere-hifi/wasm/index.ts`: `disposeAtmosHifiLutsWasmInstance()` (`6..256 pg = 0.38 MiB+`).
  - `packages/render/src/models/mesh-ops/wasm/runtime.ts`: `disposeMeshOpsWasmInstance()` (`4..256 pg = 0.25 MiB+`).
  - `packages/render/src/ambient/wasm/index.ts`: `disposeHorizonWasmInstance()` (`2..4096 pg`).
  - `packages/render/src/digging/wasm/runtime.ts`: `disposeSurfaceNetsWasmInstance()` (`1..4096 pg`).
- **Tier 1B (`2,000 ms` idle release; `WebAssembly.Module` stays cached):**
  - `packages/render/src/water/wasm.ts`: `disposeWaterTilesWasmInstance()` (`8 pg = 0.50 MiB`).
  - `packages/render/src/terrain/cache-wasm.ts`: `disposeTerrainCacheWasmInstance()` (`5 pg = 0.31 MiB`, sRGB LUT repopulated on re-instantiation).
  - `packages/render/src/waterfalls/wasm/index.ts`: `disposeWaterfallsWasmInstance()` (`2 pg = 0.13 MiB`).
  - `packages/render/src/waterfalls/wasm.ts`: `disposeWaterfallsMistWasmInstance()` (`4 pg = 0.25 MiB`), plus empty-batch early return in `packages/render/src/waterfalls/mist.ts` (`fillMistBillboardsInto`) so zero-waterfall scenes never instantiate `mist-kernel`.
- **Tests:** `packages/render/src/wasm-idle.test.ts` covers `vi.useFakeTimers()` expiration/reset/clear, zero `WebAssembly.Module` recompilation across idle disposal, zero `mist-kernel` instantiation on empty batches, and `0-ULP` bit-exact parity across dispose + re-instantiation for all `11` modules.

## Measurements (`node --expose-gc` + `WeakRef` Render Session Probe)

- Probe slice (`sky` `16384x32`, `building`, `water/tiles`, `waterfalls`, `inscriptions`, `world-markings`, `ambient/horizon`, `digging/surface-nets`, `models/mesh-ops`, plus 60 Hz hot kernels `terrain/select`, `models/cull-pack`, `shadows/cascades`, `trees`, `fauna`):
  - **Before idle release:** `187 pg` (`11.69 MiB`) live across tracked WASM memories (with `atmosphere` `12 pg`, `atmosphere-hifi` `6+ pg`, `terrain/cache` `5 pg` measured separately).
  - **After `2,200 ms` idle + GC (`node --expose-gc`):** **`48 pg` (`3.00 MiB`) pinned** — all Tier-1, Tier-1B, and previously-idle-disposed instances **`FREED`** (`-139 pg` = `-8.69 MiB` in probe slice; `waterfalls/mist-kernel` skipped `0 pg`), while all `5` 60 Hz hot kernels remain warm (`11 + 27 + 2 + 4 + 4 = 48 pg`).

## Checks Run

- `pnpm exec biome check`: passed (`14` files, `0` errors).
- `pnpm --filter @arcward/render exec tsc --noEmit`: passed.
- `pnpm --filter @arcward/render exec vitest run --project node src/wasm-idle.test.ts`: `4/4` tests passed (`149 ms`).
- Stage 1 `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`: queued next on commit before opening Draft PR.
