# 2026-12-08: fix #204 (wire worldgen `groundFor` and `safePlacement` into sim)

Tool / model: Antigravity (Gemini 4 Neon High).
Issue: #204 (`found`, `bug`, `size-S`).

## What I did

- `packages/sim/src/player/system.ts`:
  - Added `defaultGroundForRing(ring)` (and `isFullRingSpec(ring)`), wiring `@arcward/worldgen`'s
    `groundFor(ringContext(ring))` (cached per `RingSpec` in a `WeakMap`) as the default ground
    for full rings, while preserving the flat `h = 0` stand-in for partial test fixtures
    (`testRing()` without `seed`/`ringClass`).
  - Updated `placePlayer` so passing a ring's default ground keeps `rt.customGround = null`,
    ensuring subsequent ring switches automatically pick up each new ring's generated terrain.
- `packages/sim/src/player/place.ts`:
  - Extended `resolvePlacement`'s concentric search to double radii geometrically beyond 512 m
    up to `maxSearchRadiusM`, allowing wide coastal searches across macro ocean bands in < 1 ms.
- `packages/sim/src/worker.ts`:
  - Updated the `setRing` handler to place arrivals via `placePlayer` on
    `defaultGroundForRing(m.spec)` (with a ring-width coastal search `max(512, 0.48 * widthM)`
    when not starting with `?flags=fly`), so fresh starts arrive on dry walkable generated
    terrain at eye height (`groundH + EYE_HEIGHT_M`), `alt=` arrivals keep clear flight height,
    and `survey` / walking share the exact same height field.
- `packages/sim/src/index.ts`:
  - Exported the player controller public helpers (`safePlacement`, `resolvePlacement`,
    `placePlayer`, `setPlayerGround`, `getPlayerState`, `defaultGroundForRing`, `EYE_HEIGHT_M`,
    `WALK_SPEED_MPS`, `RUN_SPEED_MPS`, `createFlatGround`, `createHeightFieldGround`).
- `packages/sim/src/worker.test.ts`:
  - Added end-to-end tests verifying `setRing` places `tessaly-dawn` and all 5 ring presets
    above generated terrain, respects `altM` above vs below generated terrain, and updates
    across ring switches.

## Checks

- `pnpm test sim`: 12 files, 59/59 tests passed (incl. Chromium worker tests).
- `@arcward/sim` typecheck, Biome lint, and `node tools/check/src/cli.ts`: passed.
