# 2026-12-09 — Harden `packages/sim/src/{survey,survival,inventory}`

**Agent:** antigravity previous model (`@water-border`)  
**Branch:** `antigravity/fix-sim-survey-survival-inventory-guards`

## Summary of changes

1. **`packages/sim/src/survey/{arch.ts,survey.ts,survey.test.ts}`**
   - Guarded `viewDirection()` against non-finite `yaw`/`pitch`.
   - Guarded `intersectRingArch()` against nullish `spec`/`pos`/`dir`, extreme `R = 1e200` discriminant overflow (`!Number.isFinite(disc)`), degenerate `tiles <= 0`, and extreme `pos.ts0 = 1e308` overflow in `sNorm0` (preserving exact fast path on normal coords).
   - Guaranteed `alongCount >= 1` and `i >= 0` in `sectorCoordsAt()` so `encodeSector()` never receives `-1`.
   - Guarded nullish `spec`/`ctx`/`view`/`water.waterAt()` returns in `survey.ts`, added component-wise `safeAbsSOnRing()` for extreme `pos.ts0` passed to `sectorNameAt()` / `inspectArtificialAxisRay()`, and validated `isFiniteRingPos(startPos)` after `normalisePos()`.
2. **`packages/sim/src/survival/{model.ts,survival.test.ts}`**
   - Guarded nullish `state`/`inputs`/`hazards`/`t` in `computeAlertLevel()` and `stepSurvivalState()`.
   - Guarded `t.hypoxiaDensityThreshold <= 0` division by zero and bounded extreme `landingSpeedMps = 1e308` so `lastFallSpeedMps` / `lastFallDamage` stay finite.
3. **`packages/sim/src/inventory/{pack.ts,inventory.test.ts}`**
   - Guarded nullish `pack`/`pack.slots` across all pack operations.
   - Fixed `roundKg()` float64 overflow on extreme weights (`kg * 1000 -> Infinity`), guarded non-finite `slot.count`/`unitWeightKg` in `recomputePackWeight()`/`countPackItem()`, and rejected `Array.isArray(raw)` in `importInventorySnapshot()`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/sim typecheck`: PASS
- `pnpm --filter @arcward/sim exec biome check src/survey src/survival src/inventory`: PASS
- `pnpm --filter @arcward/sim exec vitest run --project node src/survey/survey.test.ts src/survival/survival.test.ts src/inventory/inventory.test.ts`: PASS
