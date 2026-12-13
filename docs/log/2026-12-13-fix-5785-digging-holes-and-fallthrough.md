# 2026-12-13 — Fix #5785: Digging terrain cutout void holes & Walk under-terrain safety

- **Tool / model:** Antigravity (`dig-cutout-collision`)
- **Issue:** `#5785` (`[bug] P0 Digging breaks terrain: ground holes appear when turning around and Walk player falls underneath the terrain shell`)
- **Branch:** `antigravity/fix-digging-holes-and-fallthrough`
- **Coordination:** Strictly disjoint from `#5781` (`apps/web/src/digging/**`, `apps/web/src/flags/digging.ts`, `packages/audio/src/**`). Touches only `packages/render/src/digging/**`, terrain cutout integration in `packages/render/src/terrain/**`, and carved-terrain Walk collision / under-terrain recovery in `packages/sim/src/digging/**` and `packages/sim/src/player/**`.

## Root Causes Found

1. **2D-only terrain cutouts vs 3D vertical chunks (`packages/render/src/terrain/pass.ts`, `terrain.wgsl`):**
   - `TerrainPass.#uploadDigCutouts` previously discarded `origin.h` and collapsed cutouts to 2D `(s, u, spanM)` rectangles, causing `isInDigCutout` in `fs`, `fsPrepass`, `fsPrepassFar`, and `terrain-clipmap` (`fsClipmap` / `fsClipmapFar`) to discard terrain at *every* elevation in a `16 m × 16 m` column.
   - Reproduced directly on `/r/rakar-heza?class=bishop` at both `(ts0=0, s=0, u=0)` (`h = 251.61 m`) and `(ts0=5, s=32, u=0)` (`h = 194.49 m`, `2.49 m` above the `ch=11/12` `h=192 m` plane): ghost-neighbour chunks (`0`-triangle all-solid chunks like `21:-1:11` and partial-footprint sloped chunks like `0:-2:15` covering only `u ∈ [12.98, 15.97]` while `groundH ∈ [232.34, 240.94]`) punched large sky/void holes through the ground whenever turning around.
2. **Unsynchronized `TerrainPass` cutouts vs live `DiggingPass` drawn chunks & sloped perimeter cracks (`packages/render/src/digging/pass.ts`, `packages/render/src/terrain/pass.ts`):**
   - `TerrainPass` discarded terrain immediately on `setDigCutouts`, even for chunks still queued behind `DiggingPass`'s `4 chunks/frame` upload cap, 0-triangle chunks, Option B excluded chunks, or culled chunks.
   - Non-adjacent outer cutout rims used a `0.05 m` inset (`[ds - 0.45, ds + 15.45]`), whereas Naive Surface Nets boundary dual cells (`cs = 0` in `[-1, 0]` and `cs = 16` in `[15, 16]`) can shift inward up to `0.0` and `15.0` on sloped terrain, opening cracks along outer borders.
   - `DiggingPass`'s `DIG_LARGE_RING` threshold (`maxDrawS < safeR * 0.05`) extended past `sincSafe`'s `|theta| < 0.01` Taylor branch, risking `depthCompare: 'equal'` mismatch during async prepass/lit specialization; curvature padding in frustum culling also omitted the `|h * cs| / safeR` cylinder-shift term.
3. **Walk ceiling/overhang pushdown & missing steady-state under-terrain safety invariant (`packages/sim/src/player/capsule.ts`, `packages/sim/src/player/system.ts`, `packages/sim/src/digging/system.ts`):**
   - In `stepCapsule`, hitting a downward-facing ceiling/overhang normal (`nh < -0.01`) while grounded projected `remH -= dot * nh < 0` *after* the grounded downward-clamp, and pushed `curH` downward via `hitH + nh * SKIN_WIDTH_M`. Stationary support probes also discarded upward depenetration if terrain rose/steepened underneath the capsule.
   - `player/system.ts` only checked under-terrain elevation on `ringChanged || modeEntered || teleported`, leaving no steady-state safety invariant when a Walk capsule became buried under a pinched fill/overhang roof, undone pit, or steep-slope contact (reproduced directly with `dEye = +0.85 m` buried inside solid rock after low-roof fill in a pit).

## Fixes Implemented

- **`packages/render/src/digging/pass.ts` & `packages/render/src/digging/cutouts.ts`:**
  - Track chunk `spanM` and distinguish excavated 100%-air chunks (`#allAirChunks`) from 0-triangle all-solid ghost chunks (`sdf >= 0` everywhere, ignored).
  - Add zero-allocation `collectActiveCutouts(ctx, out)` (`collectDiggingActiveCutouts`) exposing only chunks actually meshed, uploaded, and drawn this frame (plus excavated all-air chunks sitting directly above a drawn floor chunk in the same column so original surface lids still clear cleanly).
  - Tighten `DIG_LARGE_RING` to `maxDrawS < safeR * 0.009` (inside `sincSafe`'s exact Taylor domain) and include `|midH * cs| / safeR` + `2.0 m` margin in conservative frustum culling.
- **`packages/render/src/terrain/terrain.wgsl` & `packages/render/src/terrain/pass.ts`:**
  - Upgrade `DigCutoutBuffer` to 3D boxes (`su: vec4<f32>`, `h: vec4<f32>`) with union `hBounds`, and check `isInDigCutout(su, h)` across `fs`, `fsPrepass`, `fsPrepassFar`, and `terrain-clipmap` (`fsClipmap` / `fsClipmapFar`, via `commonTail` + `in.rimState.z`).
  - Synchronize `#uploadDigCutouts` against live `DiggingPass.collectActiveCutouts` when `DiggingPass` is in `ctx.passes`, merge vertically contiguous stacks, require full-face 3D coverage for zero-seam interior adjacency (so partial-height neighbours never drop outer insets on uncovered elevations), apply watertight outer inset (`0.55 m` -> `[ds + 0.05, ds + 14.95]` / `[h + 0.05, h + 14.95]`), and tighten non-adjacent outer faces against actual meshed `slot.bounds`.
- **`packages/sim/src/player/{capsule,safety,system}.ts` & `packages/sim/src/digging/{state,recovery,system}.ts`:**
  - Prevent grounded ceiling/overhang contacts from pushing capsule feet downward and preserve upward depenetration on stationary support probes.
  - Add steady-state Walk under-terrain safety & recovery (`enforceWalkUnderTerrainSafety` + zero-alloc carved-volume `createDigWalkRecovery`): guarantees `footH >= foundationHeightAt`, recovers immediately from solid burial (`dFoot > 0.25 m` or `dEye > 0.25 m`), and lifts capsules underneath untouched terrain back onto the surface while allowing unrestricted traversal inside open-air dug pits, shafts, and roofed tunnels.

## Verification

- **Off-GPU checks:** `@arcward/render` (`test:node` incl. `digging/pass.test.ts` `14/14` & `terrain/pass-lifecycle.test.ts` `24/24`), `@arcward/sim` (`test:node` incl. `player/capsule.test.ts`, `player/system.test.ts` `18/18`, `digging/digging.test.ts` `23/23`, and `wasm.test.ts` parity), `@arcward/web` (`build` + `test:node`), `bundle-budget`, and `22/22` repo checks.
- **Real Apple Metal 3 GPU check (`chromium-isolated`, `f16=true`, `sw=false`):**
  - `packages/render/src/digging/pass.browser.test.ts`: `7/7` passed (`3.28 s`), `64`-chunk warm encode `0.090 ms` (budget `<= 0.5 ms`), `0` new void-hole pixels across 360-degree yaw rotation on sloped multi-`ch` terrain with 0-triangle solid ghost neighbours, partial-footprint sloped chunks, un-uploaded cutout rects, and `materialClipmap: true`, with `> 200` visibly carved pit pixels at `yaw = 0`.
  - Full `env -u CI ARCWARD_BROWSER_WORKERS=2 pnpm check --strict` executed on the final HEAD (recorded in the PR check comment).
