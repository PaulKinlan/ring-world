# 2026-12-08: player-controller (kinematic capsule, walk/fly switch, safe placement)

Tool / model: Antigravity (Gemini 4 Neon High).
Task: `docs/tasks/player-controller.md`, issue #31, PR #122.

## What I did

- `packages/sim/src/player/capsule.ts`: kinematic capsule sweep-and-slide controller against
  the `Ground` interface from `@arcward/core` (design 21, PR 8):
  - Walk 1.4 m/s, run 5.0 m/s, horizontal input vector clamped to length 1 so diagonals are
    no faster.
  - Constant upward jump launch velocity (`sqrt(2 * 9.80665 * 1.0) ≈ 4.429 m/s`) integrated
    with an exact constant-acceleration midpoint step so jump apex is ~1.0 m at 1 g and
    scales accurately with `1 / gravityG` (~2.0 m and twice the airtime at 0.5 g, ~0.5 m at
    2 g).
  - 45° walkable slope limit (`cos(45°) ≈ 0.7071`): climbs walkable slopes smoothly, snaps
    downhill onto walkable slopes without hopping, blocks slopes > 45° (cannot walk or
    jump-spam up; slides laterally along steep walls when pushing diagonally and slides
    downhill when airborne on a steep face).
  - Standing still on a walkable slope applies no sliding gravity (zero drift over 600 ticks
    at 20°, 35° and 44°).
  - Local-frame physics around a float64 `origin: RingPos`, rebased whenever any local axis
    exceeds 1 km (`REBASE_DISTANCE_M = 1000`, design 21 rule 6), using `deltaPosS` from
    `@arcward/core` and `wrapPos` so crossing `s = 0` on both small rings and 9.6e11 m great
    rings has zero jump in position.
  - Analytic stand-in `Ground` implementations (`createFlatGround`, `createHeightFieldGround`)
    aligned with `worldgen-terrain`'s `groundFor(ctx)` seam (`from.h`/`to.h` = capsule foot
    height above datum; `hitNormal` unit vector in local `(s, u, h)` order; sea level `0` m).
- `packages/sim/src/player/place.ts`: `safePlacement(ground, target, opts)` and
  `resolvePlacement(ground, target, opts)`:
  - When `opts.altM` is provided and clear (strictly above ground, above water level `0` m,
    and free of obstacles via `sweepCapsule`), keeps the exact `altM` height and returns
    `mode: 'fly'`.
  - Otherwise finds safe ground at or near `target` that is above water (`h > waterLevelM`)
    and walkable (slope ≤ 45°), searching expanding concentric rings deterministically across
    the `s = 0` seam when needed, with a deterministic non-throwing fallback if the whole
    search radius is ocean or cliff.
- `packages/sim/src/player/system.ts`:
  - Exports `system: System` (`name: 'player'`, `order: 110`), auto-discovered by
    `packages/sim/src/core/systems.ts` right after `clock` (0) and `fly` (100).
  - Cooperates with `fly/system.ts` (`fly` owns the `flyToggle` rising edge so the two
    systems never double-toggle `view.mode`), syncing capsule foot position (`view.pos.h -
    EYE_HEIGHT_M`, lifting safely out of ground if switching from fly underground), zeroing
    stale velocity on mode switches/teleports/paths, and pausing during `followPath`.
  - Stores per-`World` runtime state in a `WeakMap<World, PlayerRuntime>` so `core/types.ts`
    required no edits. Exposes `setPlayerGround`, `getPlayerState`, and `placePlayer` for
    tests and integration wiring.

## Seam agreement with `worldgen-terrain`

Confirmed with `@worldgen-terrain` (#34) that `Ground.sweepCapsule(from, to, radiusM, heightM)`
uses foot (bottom of capsule) height for `from.h`/`to.h`, unit `hitNormal` in local `(s, u, h)`
order (`[0, 0, 1]` on flat ground, `[0, ±1, 0]` at rim walls), and M1 sea level `0` m
(`heightAt <= 0` water, `heightAt > 0` dry land).

## Measurements

Measured locally on macOS (Node 22 via `pnpm test sim`, 10,000 ticks after 2,000 warm-up ticks,
running and jumping over a continuous trigonometric hilly `HeightFieldGround`):

- Player controller tick (hilly ground): **4.29–8.01 µs per tick** (0.004–0.008 ms).
  Budget: **0.3 ms** (300 µs) — ~37×–70× inside budget. Test fails only at 10× budget (3 ms)
  per `AGENTS.md` rule 9.
- Existing `sim tick (clock + fly)` with `player` auto-discovered: **0.32 µs per tick**
  (budget 0.5 ms).

## Tests

- `packages/sim/src/player/capsule.test.ts` (11 tests): golden walk across `s = 0` forwards
  and backwards on both small (~4,194 km) and great (~9.6×10¹¹ m) rings with zero jump; walk
  1.4 m/s and run 5 m/s; climbing and descending 30° walkable slopes while staying grounded;
  45° slope limit (blocks walking and jump-spamming up 60° slopes, lateral wall slide,
  downhill slide when airborne on 60° slope); vertical cliff step sweep-path preservation
  (wall contacts never lift onto cliffs); cross-ring `+u` walkable and steep slopes;
  standing still on 20°/35°/44° slopes with < 1e-9 m drift over 600 ticks; `1/g` jump apex
  and airtime at 1 g (~1 m), 0.5 g (~2 m, ~2× airtime), and 2 g (~0.5 m, ~0.5× airtime);
  local-frame 1 km rebasing across `s = 0` on a great ring with zero jump.
- `packages/sim/src/player/place.test.ts` (7 tests): `alt=` above ground and over ocean keeps
  height in flight; `alt=` below ground or underwater falls back to ground; relocates out of
  water and off 70° cliffs onto dry walkable ground; searches across the `s = 0` wrap seam;
  works without `circumferenceM` and falls back to verified clear flight (`mode: 'fly'`) in
  all-ocean or all-cliff terrain.
- `packages/sim/src/player/system.test.ts` (9 tests): auto-discovery order (`clock`, `fly`,
  `player`); walk/run/strafe/yaw/diagonal cap; seamless `flyToggle` cooperation with `fly`
  system; underground `fly -> walk` recovery; `placePlayer` flight vs walk arrival;
  `followPath` pause and `teleport` sync; `1/g` jump apex through `stepWorld`; 1,000-tick
  determinism; 0.3 ms budget test.
- Full `pnpm test sim` (11 files, 57 tests including Chromium worker tests) and `pnpm check`
  passed locally.

## Review fixes (PR #122)

- Fixed `createHeightFieldGround.sweepCapsule` in `packages/sim/src/player/capsule.ts` so
  binary-searched wall/cliff contacts return the interpolated `lo` height along the swept
  segment instead of lifting onto `clr1.minFootH` from the obstacle side, and t=0 contacts
  only lift vertically for walkable floor normals. Added a regression test for sweeping into
  a 2 m vertical step.
- Fixed `resolvePlacement` fallback in `packages/sim/src/player/place.ts` so when no dry
  walkable ground exists within `maxSearchRadiusM` (all-ocean or all-cliff), it returns a
  verified clear flight fallback (`mode: 'fly'` at `clearH` above ground and water) instead
  of an unsupported `'walk'` placement. Added all-ocean and all-cliff fallback tests.

## Left for integration / follow-up

- `packages/sim/src/index.ts` and `packages/sim/src/worker.ts` are outside this task's `owns`
  (`packages/sim/src/player/**`). `discoverSystems()` already auto-loads `player/system.ts`
  in the sim worker; once `worldgen-terrain` (#34) merges, `m1-integration` (or a small
  wiring PR) should re-export `safePlacement`, `resolvePlacement`, `setPlayerGround`, and
  `placePlayer` from `packages/sim/src/index.ts` and attach `groundFor(ringContext(spec))`
  plus `placePlayer` on `setRing` in `packages/sim/src/worker.ts`.
