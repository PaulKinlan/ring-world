# 2026-12-09 — Frame-Sliced Whole-Ring Ecology Sim Driver (#1222)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Issue:** Closes #1222 (`Refs #537`, `docs/design/12-living-world.md`, `docs/tasks/worldgen-ecology-grid.md`)
- **Branch:** `antigravity/feat-sim-ecology-driver`

## Summary

Implemented the Layer-5 `@arcward/sim` runtime driver for the deterministic whole-ring coarse ecology grid (`@arcward/worldgen` `#1164`), gated behind `?flags=ecology`:

- **`packages/sim/src/ecology/types.ts`**: Runtime tuning constants (`ECOLOGY_SIM_FLAG`, `ECOLOGY_SIM_DEFAULT_MAX_CELLS = 2048`, `ECOLOGY_SIM_DEFAULT_COLS_PER_TICK = 16`, `ECOLOGY_SIM_DEFAULT_WARMUP_STEPS = 8`, `ECOLOGY_SIM_MAX_QUEUED_IMPULSES = 1024`), `EcologySimOptions`, allocation-free `EcologyLocalSample` + `createEcologyLocalSample`, and `EcologyDriverStatus`.
- **`packages/sim/src/ecology/state.ts`**: Per-world `WeakMap` runtime driver (`stepEcologySim`, `ecologySimEnabled`, `setEcologySimOptions`, `queueEcologyDelta`, `queueEcologyDamage`, `getEcologyGrid`, `getEcologyTreeOfLife`, `getLocalEcologySample`, `sampleLocalEcologyAt`, `getEcologyDriverStatus`, `exportEcologySnapshot`, `importEcologySnapshot`):
  - Strictly O(1) zero-allocation no-op when `?flags=ecology` is absent from `world.flags`.
  - Steps bounded column slices (`stepEcologyCols`) per sim tick and calls `commitEcologyStep` at the end of each whole-ring sweep so sliced stepping produces byte-identical state to whole-ring `stepEcologyGrid`.
  - Buffers `queueEcologyDelta` / `queueEcologyDamage` impulses during active slices (`grid.inStep === true`) and flushes them right after commit so callers never throw mid-step.
  - Commits any active slice atomically inside `exportEcologySnapshot`, and restores cleanly with fail-closed rollback on corrupt payloads in `importEcologySnapshot`.
  - Resets cleanly on ring hot-swap or minimal non-full `RingSpec` stubs, and guards non-finite `RingPos` queries.
- **`packages/sim/src/ecology/system.ts`**: Auto-discovered sim system (`name: 'ecology'`, `order: 226`, strictly after `weather-terminator` `224`).
- **`packages/sim/src/index.ts`**: Additive public re-exports for `ecology/{state,types}.ts`.
- **`packages/sim/src/ecology/ecology.test.ts`**: 7 unit & budget tests covering auto-discovery, strict flag-off dormancy, byte-identical frame-sliced equivalence vs `stepEcologyGrid`, mid-slice impulse buffering & validation, mid-slice binary snapshot round-trip & fail-closed restore, ring hot-swap + non-finite coordinate resilience, and `@arcward/perfkit` `measureBudget` CPU budget.

## Verification & Measurements

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `pnpm --filter @arcward/sim typecheck`: PASS (`tsc --noEmit`, 0 errors)
- `pnpm --filter @arcward/sim lint`: PASS (`biome check .`, 122 files, 0 issues)
- `pnpm --filter @arcward/sim exec vitest run src/ecology/ecology.test.ts src/core/sim.test.ts src/index.test.ts`: PASS (**3/3 files, 17/17 tests**)
  - Active sliced tick (`1024 cells`, `8 cols/tick`): **`18.3 us/tick`** (`0.0183 ms/tick`, runner factor `1.00`, budget `< 0.25 ms/tick`, 10× CI guard `< 2.5 ms/tick`)
  - Default flag-off `stepWorld` (`clock + fly`): **`0.95 us/tick`** (runner factor `1.11`, budget `< 0.5 ms/tick`)
