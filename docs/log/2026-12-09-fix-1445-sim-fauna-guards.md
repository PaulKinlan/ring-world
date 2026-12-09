# 2026-12-09 — Fix sim-fauna ground-cache isolation, cross-ring reset guards, night circadian sampling & Float32 s wrap (#1445)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Issue:** Closes #1445
- **Branch:** `antigravity/fix-1445-sim-fauna-guards`

## Summary

Fixed five concrete correctness bugs in `packages/sim/src/fauna/{state.ts,steering.ts}` with zero per-tick heap allocations:

1. **Per-world ground-cache isolation + swap-cull integrity (`steering.ts`, `state.ts`):**
   - Replaced module-level `scratchGroundH` / `scratchLastSampleS` / `scratchLastSampleU` / `scratchHasGround` singletons with a per-world `FaunaGroundCache` pre-allocated on `FaunaRuntime` (eliminates cross-world elevation teleportation on interleaved ticks where `(i + tickSeq) % 3 !== 0`).
   - Preserved per-slot ground cache entries during swap-with-last culling (`materializeAndCull`), cleared `hasGround[last] = 0` on cull and `hasGround[slot] = 0` on fresh spawn, and reset the cache on `reloadLocalHerds`, `setFaunaGroundProvider`, and ring switches.
2. **Cross-ring read/scatter guards & full ring-switch reset (`state.ts`):**
   - Guarded `getFaunaState` and `triggerFaunaScatter` with `rt.lastRing !== world.ring` so stale previous-ring catalogs/herds never leak after `setRing(world, nextRing)` before the next `stepFauna` tick.
   - Reset `creatures.count`, `herds.count`, `scatterCount`, `loadedSeasonBucket`, `hasLightSample`, and `groundCache` on ring switch and ring clear.
3. **First-tick night circadian light sampling (`state.ts`):**
   - Replaced the dead `!rt.hasLoadedCells` branch (which was always `false` after `reloadLocalHerds` set `hasLoadedCells = true`) with an explicit `rt.hasLightSample` flag reset on ring switch/reload, so solar elevation is sampled on the very first tick even when `(world.tick & 7) !== 0`.
   - Fixed `lastSunDotUp` calculation so night on both orbital (`sunDirLocal[2] < 0`) and shadow-square/artificial rings (`sunVisible < 0.05`) maps continuously into `[-1, 0)` instead of multiplying by `sunVisible = 0` and clamping at `0` (which previously prevented diurnal creatures from ever roosting at `< -0.05`).
4. **Float32 `s < TILE_BASE_M` normalization (`steering.ts`, `state.ts`):**
   - Added `writeNormalizedTileS` so sub-ULP negative wraps (e.g. `floorMod(-1e-7, 64) === 63.9999999`, which rounds up to `64.0` in `Float32Array`) carry `+1` into `ts0` and store `s = 0`, preserving `0 <= s < TILE_BASE_M` across both herd anchors and creatures.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/sim run typecheck`: PASS
- `pnpm --filter @arcward/sim run lint`: PASS
- `pnpm --filter @arcward/sim exec vitest run --project node src/fauna/fauna.test.ts`: **1/1 file, 10/10 tests PASS** (`creatures=130`, `0.3163 ms/tick` vs `0.40 ms` real budget / `4.0 ms` 10× CI cap)
