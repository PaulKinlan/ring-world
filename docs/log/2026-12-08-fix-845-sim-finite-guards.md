# 2026-12-08 — Guard non-finite inputs in `resolvePlacement`, `water/controller`, and `resetCraftAux` (#845)

Tool/model: `antigravity gemini-4-neon` (`@water-border`)

## What I did

Audited `packages/sim/src/{craft,player,water}/**` (staying 100% disjoint from `#816`, `#838`, and `#839`), filed `#845` (`found`, `bug`, `size-S`), and fixed three concrete non-finite / domain guard defects:

1. **`packages/sim/src/player/place.ts` (`resolvePlacement`):**
   - Guarded `circumferenceM` (`> 0`), `maxSlopeRad` (`(0, π/2)`), `capsuleRadiusM` (`> 0`), `capsuleHeightM` (`> 0`), `widthM` (`> 0`), and `target.{ts0,s,u,h}` against non-finite and out-of-range values so bad options cannot yield `maxU = NaN` (disabling rim clamping), `maxGrad = NaN`, or `NaN` placement coordinates.
2. **`packages/sim/src/water/controller.ts` (`wadeFraction`, `waterStep`, `stepSwim`):**
   - Guarded `wadeFraction` to return `0` for non-finite `depthM` (keeping `wadeSpeedFactor(NaN) === 1`).
   - Guarded `waterStep` against non-finite `state.surfaceM`, `state.depthM <= 0`, `state.flowS`, `state.flowU`, `move.moveS`, and `move.moveU`.
   - Guarded `stepSwim` against non-finite `surfaceM`, `flowS`, `flowU`, `move.moveS`, `move.moveU`, and `capsule.velH` so capsule position/velocity cannot be poisoned to `NaN`.
3. **`packages/sim/src/craft/step.ts` (`resetCraftAux`):**
   - Guarded `hoverTargetM` to require finite `>= 0` (preserving `0` for `suit`/`ship` while falling back to `DEFAULT_CRAFT_TUNING.flycycle.hoverTargetM` on `NaN`, `Infinity`, or negative inputs).

## Checks & measurements

- `pnpm --filter @arcward/sim typecheck` — passed.
- `pnpm --filter @arcward/sim lint` — passed.
- `pnpm --filter @arcward/sim exec vitest run --project node` — `20/20` files passed (`174/174` active tests, `1` skipped capture script; `stepCraft` mean: `flycycle=0.83 us`, `ship=0.77 us` vs `100 us` budget).
- `node tools/check/src/cli.ts` — passed.

## Left unfinished

None for `#845`.
