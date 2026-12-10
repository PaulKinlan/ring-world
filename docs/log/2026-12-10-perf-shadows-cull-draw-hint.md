# 2026-12-10: Shadows skip tree-cull work for reused far cascades (`CascadeFrame.drawHint`)

- **Tool / Model:** `[antigravity opus-5.5-high]` (`render-sky`)
- **Branch:** `antigravity/perf-shadows-cull-draw-hint`
- **Issue:** `Refs #4722` (Retina structural GPU follow-ups); from the read-only `shadows/` audit on the swarm board (`#11716`)

## Problem

`CascadeShadowPart.encode` (`packages/render/src/shadows/cascade-part.ts`) called every caster's `prepareShadow` before it decided which far cascades (`i >= 2`) it would reuse from an earlier frame instead of redrawing (`#tryReuseCascade`, max age 2 frames for Cascade 2). `TreeShadowCaster.prepareShadow` (`packages/render/src/trees/shadow-caster.ts`) builds its tile/chunk list from overlap with every cascade and dispatches clear/count/prefix/scatter over all those chunks. Trees cast into Cascades 0..2 (`MAX_TREE_SHADOW_CASCADES = 3`). Cascade 2 is wide, so most plant tiles are in the list only for Cascade 2. On frames where Cascade 2 is reused (the common case while walking), that culling was thrown away.

## Change

1. `shadows/cascades.ts`: new `CascadeFrame.drawHint`, a bitmask of cascades that may be redrawn this frame. It defaults to all bits set, so callers that never touch it behave as before.
2. `shadows/cascade-part.ts`:
   - Before casters prepare, plan the far-cascade reuse set and publish `frame.drawHint = ~reusePlan`.
   - The plan is conservative. Cascade 3 is checked with the strict rule (no Cascade 2 stagger leniency), which can only reject more reuses than the final decision, so every cascade left out of the hint is certainly reused.
   - The reuse test is split into a side-effect-free `#checkReuse` and `#applyReuse`. The final post-prepare decision is unchanged and still authoritative.
   - If a caster throws in `prepareShadow` and is dropped, the caster set has changed, so no far cascade may be reused (as before). In that case the survivors are prepared again with a full hint.
3. `trees/shadow-caster.ts`:
   - A tile is culled only for `cMask & drawHint`. Tiles that only touch reused cascades contribute no chunks.
   - The per-cascade variant masks and `activeCascadeMask` are still built from the full overlap, so cascade-count trimming and reuse decisions see the full caster footprint.
   - When every overlapping cascade is reused, no compute pass is opened at all.
   - `drawShadow` refuses cascades not culled this frame (`lastCulledCascadeMask`), as a guard.
   - New telemetry: `lastCulledCascadeMask`, `lastCulledChunkCount`.

Expected effect: identical images. Drawn layers receive exactly the instances they did before, and reused layers are not redrawn. Less compute in the `gpu.shadows` segment on reuse frames. The only behaviour difference is in chunk-cap overflow (`MAX_SHADOW_CHUNKS`): with the hint, fewer chunks are spent, so more tiles fit before the cap.

## Tests

- `shadows/cascade-part.test.ts` (+2):
  - `drawHint` drops exactly the reused far cascades before casters prepare, across the stagger sequence (`1111 -> 0011 -> 0011 -> 0111 -> 1011`).
  - Over 12 walking frames, every drawn cascade was in the hint.
  - A large jump hints everything again.
  - A caster throwing on a reuse frame triggers a re-prepare with a full hint, and all cascades redraw.
- `trees/shadow-caster.test.ts` (+1), with a mock device and 5 plant tiles (1 near, 4 only in Cascade 2):
  - full hint culls `20` chunks (`activeCascadeMask = 0b111`);
  - `drawHint = 0b011` culls `4` chunks, keeps `activeCascadeMask = 0b111`, and draws nothing into Cascade 2;
  - `drawHint = 0` keeps the cascades active, opens no compute pass and draws nothing.

## Verification

### Off-GPU (passed)
- `biome check` on `shadows/` and `trees/`: clean (57 files)
- `tsc --noEmit` (`@arcward/render`): clean
- `vitest --project node --repeats 10` on `cascade-part.test.ts` + `shadow-caster.test.ts`: `2/2` files, `12/12` tests
- `vitest --project node src/shadows/ src/trees/ src/models/`: `24/24` files, `235/235` tests
- `pnpm check --browser=none --no-shared-browser`: passed

### Pending `[gpu-lock]`
- Real Metal 3: `shadows/*.browser.test.ts`, `trees/pass.browser.test.ts`, `shadows/lit-wiring.browser.test.ts` (golden / parity unchanged).
- Paired bench, 5 runs per side, alternating order: `great-forest-walk` and `macbook-great-bare-high`, recording `gpu.shadows` and `gpu.frame`, normalised by `gpu.resolve` for clock drift. If it comes out neutral, it will be reported as neutral.
