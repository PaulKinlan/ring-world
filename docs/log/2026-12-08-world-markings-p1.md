# 2026-12-08 — `world-markings` PR 1/3 (`Refs #172`): deterministic surface-marking catalog, op log, surface sampler, and sim system

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `Refs #172` (PR 1/3 of `docs/tasks/world-markings.md`)
**Branch:** `antigravity/feat-172-world-markings-p1`

## Summary

Implemented PR 1/3 of `docs/tasks/world-markings.md` strictly inside `packages/sim/src/markings/**` + additive exports in `packages/sim/src/index.ts` (zero `@arcward/core` or root edits; strictly inert behind `?flags=world-markings`):

1. **`packages/sim/src/markings/catalog.ts`:**
   - Closed 16-motif Stamp & Stencil Kit (`MARKING_STAMPS`, stable atlas indices `0..15`: 8 Explorer Marks + 8 Builders' Script Glyphs) and 6 natural mineral pigments (`MARKING_PIGMENTS`: `ochre`, `chalk`, `charcoal`, `copper-oxide`, `iron-red`, bioluminescent cave `spore-ink`).
   - Map-backed `isValidStampId` / `isValidPigmentId` (zero free text per `22-multiplayer.md` MP2; prototype-pollution safe).
2. **`packages/sim/src/markings/types.ts`:**
   - Constants, multiplayer-ready `WorldMarkingRecord` & `WorldMarkingOp` (`'stamp' | 'erase'`, `seq`, `author: 'local'`, `simTimeS` — zero `Date.now()`), versioned `WorldMarkingSnapshot`, and placement limits (`0.2..1.5 m`, `8 m` reach, `2000 m` cell, `32/cell`, `256/ring`, `25 m` protected radius, `60`-tick cooldown, `48 h` exposed weathering, `0.1x` cave shelter scale).
3. **`packages/sim/src/markings/surface.ts`:**
   - `sampleMarkingSurface(ctx, store, view, maxReachM?, rollRad?)`: casts `digRaycastView`, rejects water/air/non-finite poses, computes outward unit normal via central differences on `sampleVolumeInto` / `baseDensityAt`, builds viewer-oriented orthonormal tangent rotated by `rollRad`, and detects sheltered cave ceilings/overhangs within `24 m` overhead.
4. **`packages/sim/src/markings/log.ts`:**
   - `RingMarkingLog`, `validateMarkingPlacement`, `computeWeathering`, `markingCellKey`, and `replayMarkingOps`: enforces reach, width band, orthonormal frame, protected-zone exclusion across `s = 0` via float64 `deltaPosS`, per-2 km-cell & per-ring caps, cooldown, deterministic distance + `id` sorting, and atomic `importSnapshot` validation without mutating live state on invalid snapshots.
5. **`packages/sim/src/markings/state.ts` & `system.ts`:**
   - Auto-discovered `markings` system (`order: 218`, right after `cairns` at `215`), O(1) zero-allocation no-op when disabled or steady-state, full imperative APIs, and `obs` telemetry (`markings.place`, `markings.remove`, `markings.rejected`, `markings.store.rejected`).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/sim typecheck`: PASS (`0` errors)
- `pnpm --filter @arcward/sim lint`: PASS (`85` files, `0` issues)
- `pnpm --filter @arcward/sim exec vitest run --project node`: PASS (`22/22` active files, `189/189` active tests in `2.70s`)
- Measured CPU budget: `[world-markings] idle=0.059 us/tick (budget 5 us), active(256)=0.071 us/tick (budget 50 us)`
