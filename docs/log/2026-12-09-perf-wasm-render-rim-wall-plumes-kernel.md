# 2026-12-09 — perf-wasm-render-rim-wall-plumes-kernel

**Agent:** `[antigravity gemini-flash-next]` (Wave 60+ swarm dispatch `#9798`, Step 3)  
**Branch:** `antigravity/perf-wasm-render-rim-wall-plumes-kernel` (off `21cf30235`)

## Scope

Zero-import synchronous WAT/WASM placement, O'Neill Option B Land-Strip gating, bounding-sphere frustum culling, and instance packing kernel for `packRimWallPlumesInto` (`packages/render/src/rim-wall-plumes/model.ts`), keeping `pass.ts`, `types.ts`, `rim-wall-plumes.wgsl`, `packages/render/src/index.ts`, `packages/core`, and `pnpm-lock.yaml` untouched.

## Changes

- Added `packages/render/src/rim-wall-plumes/wasm/plumes-kernel.wat` and compiled `packages/render/src/rim-wall-plumes/wasm/plumes-kernel.wasm` (`1,792` bytes `<= 4,096` B, `0` WASM imports, static 1-page `65,536` B linear memory, `0` `memory.grow`, exports `[mem, pack_plumes]`).
  - Evaluates the dual-wall (`sideIdx = 0..1`) `25`-cell circumferential grid sweep (`hash01` PRNG, Option B `isRimWallPlumeInOneillWindow` exclusion across even `6` / odd `3` bands, bounding-sphere frustum culling, `floorMod` seam wrap, and 12-float instance packing).
- Added `packages/render/src/rim-wall-plumes/wasm/build.ts` (`resolveWat2Wasm(): string | null` + `--check` tolerance when `wat2wasm` is absent) and generated `packages/render/src/rim-wall-plumes/wasm/bytes.ts`.
- Added `packages/render/src/rim-wall-plumes/wasm/runtime.ts` with a pure-JS `Int16Array(128)` `B64_LUT` decoder (`0` `atob`/`Buffer`), zero-allocation output copy into caller `outInstances`, and transparent pure-TS fallback.
- Hooked `packages/render/src/rim-wall-plumes/model.ts` (`packRimWallPlumesInto`) while retaining `fillRimPlumesCameraBasisInto` and the pure-TS path cleanly.
- Added `packages/render/src/rim-wall-plumes/wasm/wasm.test.ts` testing `<= 4,096` B cap, `0` imports, static 1-page memory (`grow(1)` throws), `atob`/`Buffer` absence, `resolveWat2Wasm() !== null`-guarded `build.ts --check`, `0`-ULP `Uint32Array` parity across open-ring, Option A, Option B (`bands=6,3`), frustum culling, and `1 AU` (`9.4e11 m`) seam wraps, missing `WebAssembly` fallback, and Rule-9 `measureBudget`.

## Checks & Measurements

- `node packages/render/src/rim-wall-plumes/wasm/build.ts --check` (and under `PATH=/usr/bin:/bin`): `OK: plumes-kernel.wasm (1792 B <= 4096 B) and bytes.ts match plumes-kernel.wat`.
- `biome check src/rim-wall-plumes`: `Checked 9 files in 16ms. No fixes applied.`
- `tsc -p tsconfig.json --noEmit` (`@arcward/render`): `PASS` (`exit 0`).
- `vitest run --project node src/rim-wall-plumes`: `2/2` test files (`8/8` tests, `960ms`):
  - `[rim-wall-plumes-wasm] open: WASM=0.830us vs TS=1.437us (1.73x); optB: WASM=1.375us vs TS=8.148us (5.93x)` (`1.85x / 5.46x` under stripped `PATH` without `wat2wasm`, `3.95x / 20.39x` inside full suite).
  - `packRimWallPlumesInto` (`pass.test.ts`): `raw=0.0014ms norm=0.0014ms (curtains=14)`.
- `vitest run --project node` (`@arcward/render` full node suite): `276/276` test files (`1,717/1,717` tests, `15.60s`).
- `node tools/check/src/cli.ts`: `17/17` checks passed.
- `@arcward/web` Vite build: `✓ built in 1.34s`.
