# 2026-12-08 — Worldgen audit: bound volume sweepCapsule steps/probes, clamp walkingFeatureId secJ, and validate unpackNetwork geometry (#861)

- **Agent:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Issue:** Closes #861
- **Branch:** `antigravity/fix-861-worldgen-bounds-validation`

## Audit Findings & Fixes

Audited `packages/worldgen/src/**` (`worker.ts`, `ecology/**`, `volume/**`, `features/**`, `overview/**`, `life/**`, `terrain/**`, `water/**`) on `origin/main@17147dc`, staying 100% disjoint from `#842` (`water/{network/tree,fine/sublattice,fine/carve}.ts`) and `#843` (`water/carve/valley.ts`).

1. **`packages/worldgen/src/volume/ground.ts` (`sweepCapsule`):**
   - Replaced `Math.sqrt(dsMove * dsMove + duMove * duMove + dhMove * dhMove)` with deterministic overflow-safe scaled norm (`maxDelta * Math.sqrt(...)`) + non-finite guard so huge finite displacements (e.g. `to.h = 1e308`) touching an edited chunk never yield `steps = Infinity` and infinite-loop.
   - Bounded `steps` (`MAX_SWEEP_STEPS = 512`) and vertical capsule probes (`MAX_CAPSULE_PROBES = 16`), plus added an open-air Lipschitz fast exit (`d < -(r * 16 + eps)`) in `spherePenetrationInto` to skip redundant 6-tap finite differences far above terrain, keeping extreme sweeps well under 100 ms.
2. **`packages/worldgen/src/features/walking.ts` (`walkingFeatureId` & `featuresNear`):**
   - Clamped `secJ = clamp(Math.round(u / S), -maxSecJ, maxSecJ)` in `walkingFeatureId` so exact half-integer `widthM / (2 * S)` rings at `u = +halfWidthM` never exceed `maxSecJ` and throw `RangeError: empty bounds` from `sectorBoundsFor`.
   - Short-circuited `featuresNear` when `[u - radiusM, u + radiusM]` lies strictly outside `[-halfWidthM, +halfWidthM]`, avoiding wasted `sectorFeatures` generation for exterior space queries.
3. **`packages/worldgen/src/water/network/pack.ts` (`unpackNetwork`) & `packages/worldgen/src/overview/inland-water.ts` (`addPackedNetworkToOverview`):**
   - Added `!(buf instanceof ArrayBuffer)` and finite/positive geometry validation (`originS`, `originU`, `cellM > 0` for non-empty lattices, `cellM >= 0` for 0-cell headers) to `unpackNetwork`.
   - Added matching `!(buf instanceof ArrayBuffer)` and `polyFloats % 2 !== 0` guards to `addPackedNetworkToOverview`.

## Checks

- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen run typecheck` & `pnpm --filter @arcward/worldgen run lint` — PASS
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/volume/guards.test.ts src/volume/volume.test.ts src/features/features.test.ts src/water/network/network.test.ts src/overview/inland-water.test.ts` — PASS
