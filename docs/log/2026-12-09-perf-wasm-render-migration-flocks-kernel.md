# 2026-12-09 — perf-wasm-render-migration-flocks-kernel

**Agent:** `[antigravity gemini-flash-next]` (Wave 59 swarm dispatch `#9713`)  
**Branch:** `antigravity/perf-wasm-render-migration-flocks-kernel` (off `d6d7b3d9`)

## Scope & Triage (`#9713`)

1. **`packages/sim/src/digging/` — skipped.** Inspected `raycast.ts`, `edit-log.ts`, `excavation.ts`, `state.ts`, and `system.ts`: `digRaycastView` runs a single view ray via `@arcward/worldgen`, `excavation.ts` performs scalar volume updates, and `edit-log.ts` maintains sparse `VolumeStore` backups. There is no 60 Hz or numeric vector hot loop suitable for a standalone WASM kernel.
2. **`packages/render/src/orbital-relays/` — skipped.** Inspected `model.ts` and `pass.ts`: `model.ts` packs an `O(1)` 32-float uniform buffer calling `@arcward/light` (`lightAtInto`) with no vector loop or `placement.ts`.
3. **`packages/render/src/migration-flocks/` — implemented.** `packMigrationFlocksInto` in `packages/render/src/migration-flocks/model.ts` updates the 5x5 debug cell grid and computes per-bird orbital trigonometry, phase interpolation, and color/size instance packing on every frame.

## Changes

- Added `packages/render/src/migration-flocks/wasm/flocks-kernel.wat` and compiled `packages/render/src/migration-flocks/wasm/flocks-kernel.wasm` (`3,325` bytes, `0` imports, 1 static 64 KiB memory page, `0` `memory.grow`, exports `[memory, pack_flocks]`).
- Added `packages/render/src/migration-flocks/wasm/build.ts` (`resolveWat2Wasm()` checks `wat2wasm`, `/opt/homebrew/bin/wat2wasm`, `/usr/local/bin/wat2wasm`, `/usr/bin/wat2wasm`, supports `--check`) and generated `packages/render/src/migration-flocks/wasm/bytes.ts`.
- Added `packages/render/src/migration-flocks/wasm/runtime.ts` (`B64_LUT` decoder, `packMigrationFlocksWasm`) and hooked `packages/render/src/migration-flocks/model.ts` with a pure-TS fallback when `WebAssembly` is unavailable.
- Added `packages/render/src/migration-flocks/wasm/wasm.test.ts` verifying `build.ts --check` (guarded by `if (resolveWat2Wasm() !== null)`), `0`-ULP `Uint32Array` bit-exact parity across small/great/Option B bands, missing/throwing `WebAssembly` fallback, and Rule-9 `measureBudget`.
- Kept `pass.ts`, `types.ts`, `*.wgsl`, `index.ts`, `packages/core`, and `pnpm-lock.yaml` untouched.

## Checks & Measurements

- `packages/render/src/migration-flocks/wasm/build.ts --check`: `PASS` (`3,325` bytes `<= 4,096` B limit).
- `biome check src/migration-flocks`: `Checked 9 files in 30ms. No fixes applied.`
- `tsc --noEmit` (`@arcward/render`): `PASS` (`exit 0`).
- `vitest run --project node src/migration-flocks`: `2` test files passed (`9/9` tests, `1.32s`).
  - `[render/migration-flocks-wasm] 60Hz pack: WASM=2.620 us vs TS=6.977 us (2.66x)`
  - `pass.test.ts` frame budget check: `0.0028ms`
- `vitest run --project node` (`@arcward/render` full node suite): `275` test files passed (`1,705/1,705` tests, `14.57s`).
- `vite build` (`@arcward/web`): `✓ built in 1.44s`.
- `node tools/check/src/cli.ts`: `17/17` checks passed.
