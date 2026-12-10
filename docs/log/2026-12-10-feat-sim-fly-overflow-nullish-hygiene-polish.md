# 2026-12-10 — `packages/sim/src/fly`: Overflow-safe teleport detection, finite pose/velocity damping guards & nullish state hardening

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-fly-overflow-nullish-hygiene-polish`
- **Scope:** `packages/sim/src/fly/{fly.ts,system.ts,fly.test.ts}`

## What changed
1. **Nullish & non-finite pose/velocity guards (`fly.ts`):**
   - Guarded nullish `fly`, `view`, `view.pos`, `input.cur`, and `vel` across `flySpeed`, `setFlySpeed`, `applyWheel`, `resetFlyDampedVelocity`, `flyStep`, and `flyStepSmooth`.
   - Verified all four `view.pos.{ts0,s,u,h}` fields are finite before stepping or calling `wrapPos` in `flyStep` and `flyStepSmooth` so a `NaN` `ts0` never poisons position wrapping.
   - Guarded damped velocity updates in `flyStepSmooth` against non-finite overflow (`Number.isFinite(nextVel) ? nextVel : target`).
2. **Overflow-safe teleport detection & nullish world guard (`system.ts`):**
   - Replaced raw `deltaPosS(a, b, circumferenceM)` inside `posChangedExternally` with overflow-safe `wrapFlyDeltaS` (fast-path `deltaPosS` on canonical coordinates, modular `TILE_BASE_M` fallback on extreme `ts0 = 1e308` or non-quantized circumferences, treating non-finite deltas as external teleports).
   - Guarded `system.tick(world, dtS)` against nullish `world`, `input.{cur,prev}`, `view.pos`, and `fly`.
3. **Regression tests (`fly.test.ts`):**
   - Added tests covering nullish arguments across every fly helper and `system.tick`, `NaN` `pos.ts0` bail-out, and extreme `ts0 = 1e308` teleport detection under `?flags=traversal-feel`.

## Verification & measurements
- `./node_modules/.bin/biome check packages/sim/src/fly/`: **4 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/fly/ src/player/traversal-feel.test.ts`: **2/2 files, 23/23 PASS** (`traversal-feel hilly sprint tick = 40.14 us` vs `300 us` budget)
- `node tools/check/src/cli.ts`: **17/17 PASS**
