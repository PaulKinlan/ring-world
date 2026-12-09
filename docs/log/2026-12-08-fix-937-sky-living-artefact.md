# 2026-12-08 — Fix `#937`: `sky-living-artefact` `conditionOverride`, zero-alloc counts, non-finite guards, and scissor/pass cleanup

**Tool / model:** `[antigravity gemini-4-neon]`
**Issue:** `#937`
**Branch:** `antigravity/fix-937-sky-living-artefact`

## Context

Post-merge audit of `#812` (`packages/render/src/sky-living-artefact/**`) + live Apple Metal 3 check (`node tools/bench/gpu-checks/sky-living-artefact-signals.ts --headless`: 4/4 scenes `0` errors, `flashPassed: true`).

## Fixes

1. **`packages/render/src/sky-living-artefact/schedule.ts`:**
   - Forwarded `effectiveCondition` (`conditionOverride ?? ring.condition`) into `evaluateThrustersInto`, `evaluateArchBeaconsInto`, and `evaluateFaultArcsInto` so `setDebugOverride({ condition })` and `evaluateSignalsInto(..., conditionOverride)` match `ring.condition` identically (thruster duty/idle, wrecked amber beacons, and fault idle ember).
   - Replaced per-frame object allocations in `countsForCondition()` with 4 static `readonly` constants (`COUNTS_PRISTINE`, `COUNTS_WEATHERED`, `COUNTS_FAILING`, `COUNTS_WRECKED`).
   - Guarded `dayS = plates.periodS / plates.count` underflow/overflow, `rawSlotPhase`, `rc`/`halfWOverR`/`u0OverR`, and `lightAtInto` sample fields (`sunVisible`, `skyLight`) + `intensity` against `NaN`/`Infinity`.
2. **`packages/render/src/sky-living-artefact/pass.ts`:**
   - Guarded `encode()` against non-finite or sub-pixel `ctx.width`/`ctx.height` (`< 1`, `NaN`), non-finite `ctx.view.{yaw, pitch, fovRad}`, `fillCameraFrustumBasis() === false`, and Float32-overflowing camera scratch uniforms (`#skyCamScratch[0..6]`, preventing `-Infinity` `cCyl` from producing `NaN` in `signals.wgsl:archCoverage`).
   - Replaced `Math.max(r, g, b) <= 0.001` checks with finite + `!(Math.max(r, g, b) > 0.001)` guards so `NaN` radiance cannot reach GPU uniforms.
   - Wrapped clipped scissor + draw + `ownPass.end()` in `try { ... } finally { ... }` so a throwing GPU call always restores full-framebuffer scissor on shared coalesced passes and closes owned render passes.
3. **Tests:** Added TDD regression tests in `schedule.test.ts` and `lifecycle.test.ts` (confirmed 3 new tests failed before the fix and pass after).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS (`337` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-living-artefact/`: PASS (`2/2` files, `11/11` tests)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-living-artefact/pass.browser.test.ts`: PASS (`1/1` file, `2/2` WebGPU tests)
