# 2026-12-10 — Fix Walking Mechanics Stalls & Wading Speed Decay (`#4785`)

**Tool / model:** `[antigravity gemini-4-neon]` (`m2-craft`)
**Issue:** `#4785` (`bug(sim): walking moves briefly when holding W then almost stops`)
**Branch:** `antigravity/fix-4785-walking-mechanics`

## Root Causes Diagnosed

An 80-trajectory sweep across 10 generated rings (`tessaly-dawn`, `amber-reach`, `amber-hollow`, `saffron-step`, `nurril-kaszu-kolpir`, `ba-bil`, `vesper-arc`, `ochre-vale`, `cobalt-rim`, `cinder-span` × 8 headings, 6 seconds holding `W`) revealed **59 / 80 trajectories (`73.8%`, `4,813` stalled ticks)** stalling to `0.00–0.29 m/s` on completely walkable terrain (`nh = 0.72..1.00`), plus a wading speed decay bug.

Four interacting bugs caused the stalls:

1. **Downhill slope projection diving into concave terrain & cliff lips (`packages/sim/src/player/capsule.ts` & `wasm/capsule-kernel.wat`)**:
   - `stepCapsule` projected grounded movement onto `groundNormal` with `remH = -(rawS * ns + rawU * nu) / nh`. On curved/side-sloped downhill terrain where the hemisphere contact normal was steeper than the terrain directly ahead, `remH < 0` drove the capsule straight into the floor after `0.05–2.0 mm` (`SKIN_WIDTH_M / Δslope`), exhausting all 4 `MAX_SLIDE_ITERS` against the same normal (`4 × 1.5 mm = 6 mm/tick` -> `0.04–0.5 m/s`) even though post-move ground snap already handles descending smoothly.
   - Upward penetration recovery (`movedH > 0`) was subtracted from `remH`, pushing `remH` negative and distorting remaining slide length.
2. **Concave walkable terrain chord-sagitta trap (`packages/sim/src/player/capsule.ts`)**:
   - On concave bowls, ridged-noise creases, and undulating valleys, straight tangent chords hit curved walkable ground repeatedly and exhausted `MAX_SLIDE_ITERS = 4` leaving most of the tick's horizontal travel unspent.
3. **Coarse `±rOuter` gradient & missing forward interior probes (`packages/worldgen/src/terrain/ground.ts`)**:
   - `sampleSurface` estimated local slope only across `±rOuter` (`±0.35 m`), which cancelled out over crests/bumps (`amber-hollow`) and inverted sign across V-valley creases (`amber-reach`), falling back to center contact `[0, 0, 1]` or wrong-sign normals.
   - Forward-direction probing skipped pure cardinal headings (`Math.abs(fwdS) > 1e-4 && Math.abs(fwdU) > 1e-4`) and skipped the `(0, rOuter)` interior, and `SLOPE_HORIZ_SQ_EPS = 1e-4` ignored gentle `< 0.57°` slopes.
4. **Wading drag compounding per tick under `traversal-feel` (`packages/sim/src/player/system.ts`)**:
   - `system.ts` fed wading-scaled `rt.capsule.vel` (`move * wadeSpeedFactor(depth)`) back into `rt.feel.vel` on every tick, compounding the `0.4×` wading factor every tick down to `~0.12×` land speed (`~0.49 m/s` instead of `1.6 m/s`).

## Fixes

- **`packages/worldgen/src/terrain/ground.ts`**:
  - Lowered `SLOPE_HORIZ_SQ_EPS` from `1e-4` to `1e-6` so gentle `0.06°–0.57°` slopes get exact tangent normals.
  - Extended forward-direction probing in `sampleSurface` to ALL horizontal headings (cardinal and diagonal) with a mid-radius (`0.5 * rOuter`) probe plus forward refinement on rising/curved profiles.
  - Added tight local `±MIN_GRAD_EPS_M` (`±0.05 m`) cardinal + tangent fallback whenever outer cardinals exhibit local curvature (`curvS/curvU > CURVATURE_REFINE_M`), ensuring crests, bumps, and valley creases report accurate local facet normals.
- **`packages/sim/src/player/capsule.ts` & `packages/sim/src/player/wasm/capsule-kernel.wat` (rebuilt `capsule-kernel.wasm` = `3,736 B <= 4,096 B` + `bytes.ts`)**:
  - Kept grounded downhill sweep horizontal (`remH = Math.max(0, rawH * scale)`) while preserving slope-foreshortened surface speed, letting post-move ground snap follow descending slopes cleanly without diving into concave bowls or snagging on cliff lips.
  - Clamped grounded `remH >= 0` after `hitH - curH` subtraction so upward penetration recovery never drives `remH` downward.
  - Added a bounded **grounded walkable terrain-conform** pass (shared across both WASM and TS paths for `1e-12` parity) when slide iterations finish exclusively against walkable surfaces (`!hitUnwalkable && landedWalkable`) with unspent horizontal travel: sweeps up (respecting ceilings/overhangs), horizontally, and down with strict `isWalkableNormal` (`<= 45°`) and average-slope (`rise <= prog * tan(45°) + 0.025`) guards so cliffs, steep ramps, and tall ledges remain strictly blocked.
- **`packages/sim/src/player/system.ts`**:
  - Avoided overwriting `rt.feel.vel` with wading-scaled `rt.capsule.vel` during `mode === 'wade'` (only damping proportionally when a wall/cliff actually blocks movement), restoring exact `wadeSpeedFactor(depth)` wading speed while keeping FOV/strider decay bound to real resolved speed.

## Measurements (Before vs. After)

| Metric | Before | After |
| --- | --- | --- |
| 80-trajectory 10-ring walk sweep (`traversal-feel`, dry walkable ground) | `59 / 80` stalled (`4,813` stall ticks) | **`0 / 80` stalled (`0` stall ticks)** |
| 40-trajectory 5-ring default walk sweep (`1.4 m/s`, dry walkable ground) | stalled on curved valleys/crests | **`0 / 40` stalled (`0` stall ticks)** |
| 40-trajectory 5-ring sprint sweep (`9.5 -> 15.0 m/s`, dry walkable ground) | stalled on curved valleys/crests | **`0 / 40` stalled on walkable ground** (blocks cleanly on `45.6°` cliffs) |
| Wading speed at `depth = 1.2 m` (`traversal-feel`, expected `2.08 m/s`) | decayed to `~0.71 m/s` | **`2.08 m/s` (`4.0 * wadeSpeedFactor(1.2)`)** |
| `sim/player` hilly-ground tick budget (`system.test.ts`, budget `300 us`) | `27.55 us` | **`18.23 us` (-34%)** |
| `worldgen` scalar `heightAt` / `sweepCapsule` (`wasm-scalar.test.ts`) | within budget | `heightAt = 2.02 us`, `sweepCapsule = 0.213 ms` |
| `capsule-kernel.wasm` binary size (limit `4,096 B`) | `3,712 B` | **`3,736 B` (`<= 4,096 B`)** |
| Real Chromium E2E on `amber-hollow` (`walk-mechanics.browser.test.ts`) | stalled on 8/8 headings | **PASS (`6.2 s`): sustained `W`, `Shift+W`, `D`, `S`, `Space` jump** |

## Tests Added

- `packages/worldgen/src/terrain/ground.test.ts`: local normals on concave V-valleys, cardinal ridge crests/bumps, and gentle `0.3°` slopes (`#4785`).
- `packages/sim/src/player/capsule.test.ts`: walking & sprinting across concave parabolic bowls, sharp C0 V-creases, and side-sloped undulating downhill bowls (`#4785`).
- `packages/sim/src/player/system.test.ts`: continuous real-ring walking (`amber-reach`, `amber-hollow`, `nurril-kaszu-kolpir`) in both `traversal-feel` and default modes + exact `wadeSpeedFactor` wading (`#4785`).
- `apps/web/src/skeleton/walk-mechanics.browser.test.ts`: real Chromium E2E on `amber-hollow` holding `KeyW` with OS key-repeat, `ShiftLeft+KeyW` sprint, `KeyD` strafe, `KeyS` reverse, and `Space` jump (`#4785`).
