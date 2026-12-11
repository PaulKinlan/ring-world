# 2026-12-11 — `worldgen-hull`: Undercroft hatches & underside hull surface (#4951)

- **Tool / model:** `[antigravity render-taa]`
- **Issue:** Closes `#4951` (`docs/tasks/worldgen-hull.md`, `docs/design/60-the-hull-walk.md`)
- **Branch:** `antigravity/feat-4951-worldgen-hull`
- **Flag:** `?flags=hull-walk` (`HULL_WALK_FLAG = 'hull-walk'`)

## What was built

1. **Deterministic hull underside & hatch API (`packages/worldgen/src/hull/**`, exported via `@generated` `packages/worldgen/src/index.ts`):**
   - `types.ts`: `HULL_WALK_FLAG`, `HULL_MATERIALS` / `HULL_MATERIAL_IDS` (`plate`, `rib`, `patch`, `scar`, `radiator`, `rim-root`, `spill-pipe`, `hatch`, `window-frame`), `HULL_FEATURE_KINDS`, `HullDetail` (`coarse` / `medium` / `fine`), `HullSector`, `HullHatch`, `HullSurfaceSample`, `HullFeature`, `WeakMap`-cached `HullContext`, `computeHullDatumM(ctx)` (`Math.min(-520, Math.floor(ctx.minPossibleHeightM - 360))`, strictly below `foundationHeightAt` across every ring class), and wrap-safe integer cell hashing (`hashHullCell2`, `u32ToUnit`, `normaliseHullTS`).
   - `cells.ts`: Zero-allocation periodic hull field evaluator (`evalCoreHullSurfaceInto` + per-feature cell evaluators `evalScarCell`, `evalRadiatorCell`, `evalSpillPipeCell`, `evalPatchBayCell` with caller-supplied scratch structs to eliminate aliasing):
     - `512 m` primary structural girders aligned to the Builders' undercroft lattice, `64 m` cross-ribs, `32 m` modular deck plates with recessed panel seams (`detail >= 2`), and bolted repair patch bays (`512 m` periodic cells).
     - `2,048 m` meteorite impact scars (crater bowl, raised rim, and `fine`-detail micro-pitting).
     - `1,024 m` thermal radiator fields (recessed bay + `4 m` pitch glowing louver fins, `emissive > 0`).
     - `1,024 m` sea spill-pipe pressure-relief vent manifolds strictly gated on interior terrain lying beneath deep sea (`heightAt(ctx) < ctx.waterLevelM - 2`, cached per cell in `hctx.spillSeaCache`).
     - Rim-wall buttress roots along both outer edges (`|u| >= 0.86 * halfWidthM`), rising on `512 m` primary rib centers.
     - O'Neill Option B (`oneill-banded-v1`) honesty: glass window strips cleanly resolve to `'window-frame'` mullions and never spawn opaque deck features or undercroft hatches.
     - Every periodic period is an exact integer divisor of ring circumference so `s = 0` wraps smoothly with zero discontinuity.
   - `hatches.ts`: `hullHatches(ctx, sector)` and `hullHatchesNear(ctx, pos, radiusM)`. Scales hatch super-cell dimensions (`hatchCellSM` / `hatchCellUM`, snapped to multiples of `512 m`, `<= 4×4` cells per sector) so every ring class (`small`, `bishop`, `orbital`, `tuned`, `great`) evaluates in `O(1)`. Every hatch is anchored to an exact `512 m` Builders' undercroft junction, excludes Option B window strips, and is verified live via `caveSampleInto(...)` (`carveM > 0 && kind === 'undercroft'`) so the interior end of every shaft opens into a real navigable undercroft chamber.
   - `surface.ts`: `hullSurface(ctx, pos, detail)` and zero-allocation `hullSurfaceInto(ctx, pos, detail, out)` (applying exterior hatch airlock collar recess `-0.45 m` at `detail >= 2` and computing wrap-safe finite-difference outward unit normals pointing toward `-h` / outside space).
   - `features.ts`: `hullFeaturesInSector(ctx, sector)` (O(1) bounded strided sector survey with per-kind diversity capping so sectors return balanced surveys of hatches, scars, radiators, spill-pipes, rim-roots, and patch bays) and `hullFeaturesNear(ctx, pos, radiusM)`.
2. **Standalone workbench (`packages/worldgen/workbench/hull.html` + card in `packages/worldgen/workbench/index.html`):**
   - Renders shaded hull relief, material IDs, relief height, boot grip, and thermal emissive maps across all ring classes (`small`, `bishop`, `orbital`, `tuned`, `great`, `oneill-banded-v1`), with hatch overlays and click-to-probe telemetry. Zero `innerHTML` and zero `!important`.
3. **Design doc update (`docs/design/60-the-hull-walk.md`):**
   - Added "As built (#4951)" documenting the implemented hull datum, periodic structural grammar, undercroft-verified hatch shafts, Option B glass-strip behavior, and zero-allocation surface query API.

## Verification & Measurements

- **Unit tests (`packages/worldgen/src/hull/hull.test.ts`):**
  - `pnpm --filter @arcward/worldgen exec vitest run --project node --repeats 4 src/hull/hull.test.ts`: **5/5 tests × 5 repeats (25/25) PASS in `1.62 s`**.
  - Covers:
    1. Exact repeatability across all 5 ring classes (`small`, `bishop`, `orbital`, `tuned`, `great`) + O'Neill Option B (`oneill-banded-v1`) window-strip honesty (`window-frame`, `0` hatches in glass bands).
    2. Live undercroft verification (`caveSampleInto(...) -> carveM > 0 && kind === 'undercroft'`, `hatch.pos.h < foundationHeightAt`, `shaftLengthM > 20`, exterior `hullSurface` reports `'hatch'`).
    3. `s = 0` wrap continuity (height difference `< 0.5 m` across `1 m` step straddling seam, matching unit outward normals) + outward normal length `1.0 ± 0.01`, `normalH < -0.5` on flat deck.
    4. Feature diversity (`plate`, `rib`, `patch`, `scar`, `radiator`, `rim-root`, `hatch`), sea-gated `spill-pipe` verification (`heightAt < waterLevelM - 2`), and `hullFeaturesNear` / `hullHatchesNear` consistency.
    5. Zero-allocation `hullSurfaceInto` parity with `hullSurface` + `measureBudget` (`1,024` fine samples = **`2.28–2.53 ms`**, well inside the `5 ms` real / `50 ms` CI budget).
- **Workbench preview screenshots (deterministic `384×384` `fine`-detail renders, visually inspected):**
  - ![Amber Hollow hatch & impact scar](2026-12-11-feat-4951-worldgen-hull/hull-amber-hollow-hatch.png) — `1,536 m` span around sector 0's first undercroft hatch (`4 m/px`), showing `512 m` primary girders, `64 m` cross-ribs, `32 m` deck plates, meteorite impact crater bowl/rim, and the cyan-ringed undercroft hatch.
  - ![Rim-wall buttress root band across s = 0 seam](2026-12-11-feat-4951-worldgen-hull/hull-rim-root-seam.png) — `1,536 m` span centered at `u = 0.92 * halfWidthM, ts0 = 0, s = 0`, showing heavy alloy rim-wall buttress roots stepping seamlessly across the `s = 0` wrap seam.
  - ![O'Neill Option B glass window transition](2026-12-11-feat-4951-worldgen-hull/hull-oneill-window-seam.png) — `3,072 m` span on `oneill-banded-v1`, showing solid deck plates, bolted patch bays, and glowing radiator fields stopping cleanly at the translucent `'window-frame'` glass strip.
- **Off-GPU `pnpm check --browser=none --no-shared-browser`:** recorded on the commit in the PR body & check comment; uncached `@arcward/worldgen:test:browser` check queued in `[chromium-slot]`.

## Unfinished / Follow-ups

- Downstreams unblocked once this PR merges: `#4952` (`sim-hull-walk`), `#4953` (`render-hull`), and `#4954` (`web-hull-walk`).
