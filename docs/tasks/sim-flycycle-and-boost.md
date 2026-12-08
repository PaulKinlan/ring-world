---
id: sim-flycycle-and-boost
title: "Flycycle, personal craft, suit boost, and rotating-ring flight physics"
milestone: M2
wave: 11
package: packages/sim
owns:
  - packages/sim/src/craft/**
  - packages/sim/src/index.ts   # additive re-exports only
depends_on: [core-contracts, ringspec, sim-core, player-controller, sim-water]
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 05-architecture.md
  - 08-performance-and-observability.md
  - 13-fast-travel.md
  - 21-player-movement-and-camera.md
  - 30-accessibility.md
  - 35-water.md
---

## Goal

Add a pure, deterministic, opt-in traversal physics module and auto-discovered sim system
behind `?flags=craft` (`packages/sim/src/craft/**`) covering the three personal fast-local
and mid-range movement tiers proposed in GitHub issue `#331` (grounded in
`docs/design/13-fast-travel.md` and the "Vehicles, a jet pack, ring transit, ships" row of
`docs/design/21-player-movement-and-camera.md`):

1. **Suit boost (`'suit'`):** a short, rechargeable on-foot mid-air jet dash that augments
   walking and jumping without altering ordinary walk, `Shift`-sprint, or grounded jumps.
2. **Flycycle (`'flycycle'`):** a responsive, open-air ground-effect skim craft that rides a
   damped hover cushion over both terrain (`Ground`) and surface water (`Water`), banks
   into turns (first-person comfort readout only — decision
   `2026-12-08-first-person-camera`), hops over low ridges, and fires a rechargeable boost
   thruster.
3. **Personal ship (`'ship'`):** an atmospheric cruiser whose aerodynamic drag tapers
   smoothly to exact zero above the ring's atmosphere slab so pulse burns carry the player
   onto drag-free, rotating-frame ballistic / sub-orbital chords across a ring.

Because `packages/sim/src/craft/**` uses exact rotating-frame cylindrical kinematics derived
from `RingSpec` (`docs/design/01-physics-and-scale.md`), flying anti-spinward measurably
unloads apparent weight down to `0 g` when cancelling `ring.spinMps`, flying spinward feels
heavier, and ascending or descending exhibits true Coriolis drift along the spin axis —
dramatically noticeable on `bishop` and `small` rings and naturally vanishing on `great`
rings, with zero branching on `ring.ringClass` (decision `2026-12-08-open-ring-classes`).

All behaviour stays strictly inactive unless `?flags=craft` is present in `world.flags`.
This v1 sim task requires **no** edits to `packages/core`, `packages/input`,
`packages/transport`, `packages/sim/src/player/**`, or `packages/sim/src/fly/**`. Tuning
constants and the hover cushion model remain **provisional** (issue `#331` is an open
enhancement proposal pending Paul's final tuning sign-off).

## Consumes

- From `@arcward/core` (no contract edits):
  - `RingPos`, `RingSpec`, `Ground`, `Water`, `InputState`, `INPUT_BUTTONS`, `TILE_BASE_M`,
    `FRAME_BUDGET_MS` (`sim: 2 ms`), `normalisePos`, `deltaPosS`.
  - Coordinate convention (`packages/core/src/coords.ts`): right-handed float64 `(s, u, h)`
    with `+s` spinward (`yaw = 0`), `+u` across the ring (`yaw = +π/2`), and `+h` inward
    toward the ring axis ("up").
- From `@arcward/obs`:
  - `obs.event(...)` for low-frequency lifecycle transitions only (`craft.tier`,
    `craft.mount`, `craft.dismount`, `craft.boost.start`); never emit per-tick events.
- From `packages/sim` internals (read/call only; do not modify):
  - `System`, `World` (`packages/sim/src/core/types.ts`) — note auto-discovery in
    `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts', { eager: true })`)
    and central pointer-look integration via `applyLook` in `packages/sim/src/core/sim.ts`
    (do **not** re-apply `lookAccumX` / `lookAccumY`).
  - `wrapPos` (`packages/sim/src/core/pos.ts`), `copyPos` (`packages/sim/src/core/world.ts`),
    `discretePressCount` (`packages/sim/src/core/input.ts`).
  - `STANDARD_GRAVITY_MPS2` (`9.80665 m/s^2`, matching `G0` in
    `packages/ringspec/src/constants.ts`, which is internal to `@arcward/ringspec`),
    `EYE_HEIGHT_M` (`1.65 m`) (`packages/sim/src/player/capsule.ts`), and `getPlayerGround` /
    `getPlayerState` (`packages/sim/src/player/system.ts`) — reuses the worker's cached
    ground instead of creating a duplicate `RingContext`.
  - `activeWater` and `isSurfaceWater` (`packages/sim/src/water/state.ts`).
- Layer boundary (`packages/sim/AGENTS.md`, Layer 5): depend only on existing `@arcward/sim`
  workspace dependencies (no `pnpm-lock.yaml` changes, no `@arcward/detmath` import unless a
  separate dependency PR adds it; stick to finite IEEE 754 float64 arithmetic with explicit
  non-finite input guards).

## Produces

All implementation and tests live in `packages/sim/src/craft/`, with additive export lines
appended to `packages/sim/src/index.ts`:

### Constants and types (`types.ts`, `tuning.ts`)

- `CRAFT_FLAG = 'craft'`: flag token checked in `world.flags`.
- `CraftTier = 'none' | 'suit' | 'flycycle' | 'ship'`.
- `MountedCraftTier = 'flycycle' | 'ship'`.
- `CraftControls`: pure input struct decoupled from `World` for deterministic unit tests,
  benchmarks, and future client prediction:
  - `forward: number` (`-1..1`), `strafe: number` (`-1..1`), `ascend: boolean`,
    `descend: boolean`, `boost: boolean`, `boostPressed: boolean`, `yaw: number`,
    `pitch: number`, `reducedMotion?: boolean`.
- `CraftState`: float64 kinematic & telemetry snapshot (all fields finite after every step):
  - `tier: CraftTier`, `mounted: boolean`
  - `pos: RingPos` (normalised, `0 <= s < TILE_BASE_M`, representing craft/feet anchor datum
    for mounted craft or eye offset anchor for telemetry; specify eye height per tier in
    `tuning.ts`)
  - `velS: number` (local tangential velocity `r_eff * dθ/dt` relative to the spinning ring,
    `m/s`), `velU: number` (axial velocity, `m/s`), `velH: number` (radial-inward "up"
    velocity, `m/s`)
  - `rollRad: number` (first-person comfort-clamped bank angle readout, positive banking
    into right turns; `0` when stationary or unmounted; attenuated when `reducedMotion` is
    `true`, capped at `<= 0.22 rad`)
  - `energy: number` (boost capacitor in `[0, 1]`), `boostActive: boolean`,
    `rechargeDelayS: number`
  - `altAglM: number` (height above effective support surface `max(groundH, waterSurfaceM)`
    when over surface water, else `groundH`)
  - `overWater: boolean`, `grounded: boolean`
  - `airDensity: number` (relative to Earth sea level, `0` in vacuum or at/above atmosphere
    top), `effectiveG: number` (apparent outward acceleration in units of
    `STANDARD_GRAVITY_MPS2`)
  - `discontinuity: boolean` (true for the single tick on mount/dismount, ring change,
    external teleport, or instantaneous speed jump above `DISCONTINUITY_DELTA_SPEED_MPS`,
    exposing a clean reset cue for future temporal anti-aliasing integration)
- `CraftTierParams` and `DEFAULT_CRAFT_TUNING: Readonly<Record<Exclude<CraftTier, 'none'>, CraftTierParams>>`
  in `tuning.ts`, explicitly marked **provisional** pending design acceptance:
  - `suit`: mid-air dash speed impulse `~18 m/s`, constant upward launch velocity boost
    `SUIT_DASH_UP_MPS ≈ 7.0 m/s` (matching `stepCapsule`'s constant-launch convention in
    `packages/sim/src/player/capsule.ts:195` so upward apex gain `v^2 / (2g)` scales
    inversely with `gravityG`, equivalent to `~2.5 m` from rest at `1 g`), capacitor drain
    per dash `0.5`, minimum trigger charge `0.35`, recharge delay `0.45 s`, full recharge
    `~1.8 s` grounded (`~3.6 s` airborne).
  - `flycycle`: target hover clearance `1.8 m` (trim adjustable within `[1.0, 3.5] m` via
    `ascend`/`descend`, plus brief ridge-hop impulse), hard clearance floor `0.5 m`,
    critically damped hover spring-damper, cruise speed `~35 m/s`, boost speed `~85 m/s`,
    eye offset `1.35 m` above craft datum, strong lateral carving grip with responsive
    drift decay, thruster/repulsor hover cushion active even on vacuum rings (provisional so
    vacuum rings remain traversable).
  - `ship`: hard clearance floor `1.2 m`, eye offset `1.8 m`, sea-level (`rho = 1`) drag
    equilibrium cruise `~250 m/s`, atmospheric boost equilibrium `~900 m/s`, climb/thrust
    authority exceeding `max(1.8, 1.5 * gravityG) * STANDARD_GRAVITY_MPS2` so the ship can ascend smoothly out
    of gravity wells on any valid ring preset, capacitor drain/recharge supporting sustained
    sub-orbital pulse burns, hard speed cap `Math.max(2_000, 1.05 * vSpin)` (derived from
    ring spin speed; leaving-the-ring escape stays out of scope).
  - Safety envelopes: `MIN_AXIS_CLEARANCE_M = 1_000` (guards the `r_eff = 0` axis
    singularity), `RIM_MARGIN_M = 50` (soft clamp keeping `u` inside
    `[-ring.widthM / 2 + RIM_MARGIN_M, ring.widthM / 2 - RIM_MARGIN_M]`, clamping cleanly to
    `0` on degenerate test widths `<= 2 * RIM_MARGIN_M`), `EARTH_SCALE_HEIGHT_M = 8_500`,
    `AIR_THICKNESS_1G_M = 30_000` (local mirror of `packages/render/src/sky/geometry.ts:15`
    so Layer-5 `@arcward/sim` does not import sibling Layer-5 `@arcward/render`),
    `ATMOSPHERE_FADE_FRACTION = 0.15`.

### Pure rotating-ring & atmosphere physics (`physics.ts`, `step.ts`)

- `ringGravityMps2(ring: Pick<RingSpec, 'gravityG'>): number`: returns
  `gravityG * STANDARD_GRAVITY_MPS2`, defaulting non-finite or `<= 0` `gravityG` safely to
  `1 * STANDARD_GRAVITY_MPS2`.
- `ringOmegaRadS(ring: Pick<RingSpec, 'radiusM' | 'gravityG' | 'spinMps'>): number`: derives
  angular rate `ring.spinMps / ring.radiusM` when `ring.spinMps` and `ring.radiusM` are
  finite and `> 0`, falling back to `Math.sqrt(ringGravityMps2(ring) / ring.radiusM)`.
  Reference values derived from `docs/design/01-physics-and-scale.md` at `gravityG = 1`
  (`STANDARD_GRAVITY_MPS2 = 9.80665 m/s^2`):
  - `bishop` (`r = 1,000 km`): `v_spin = 3,131.6 m/s`, `omega = 3.1316e-3 rad/s`, `T = 33.4 min`
  - `small` (`r = 5,000 km`): `v_spin = 7,002.4 m/s`, `omega = 1.4005e-3 rad/s`, `T = 74.8 min`
  - `tuned` (`r = 100,000 km`): `v_spin = 31,315.6 m/s`, `omega = 3.1316e-4 rad/s`, `T = 334.4 min`
  - `orbital` (`r = 1,860,000 km`): `v_spin = 135,056.9 m/s`, `omega = 7.2611e-5 rad/s`, `T = 1,442.2 min`
  - `great` (`r = 153,000,000 km`): `v_spin = 1,224,915.3 m/s`, `omega = 8.0060e-6 rad/s`, `T = 13,080.2 min`
- `craftAirThicknessM(ring: Pick<RingSpec, 'gravityG' | 'rimWallHeightM'>): number`: local
  mirror of `ringAirThicknessM` in `packages/render/src/sky/geometry.ts:102-106` (kept local
  because Layer-5 `@arcward/sim` cannot import sibling Layer-5 `@arcward/render`; may later
  be hoisted into `@arcward/core` by a small `contract-*` PR):
  `g = Math.max(0.1, safeGravityG)` and
  `Math.min(AIR_THICKNESS_1G_M / g, Math.max(100, ring.rimWallHeightM * 0.95))` (`30 km` on
  a `1 g` reference ring with rims `>= 31.6 km`, matching the visible sky and high-fidelity
  atmosphere lid rather than retaining drag past the rendered atmosphere edge).
- `airDensityAt(ring: Pick<RingSpec, 'atmosphere' | 'gravityG' | 'rimWallHeightM'>, heightM: number): number`:
  - Returns exact `0` when `!Number.isFinite(ring.atmosphere.density) || ring.atmosphere.density <= 0`.
  - Computes `scaleHeightM = EARTH_SCALE_HEIGHT_M / Math.max(0.1, safeGravityG)` and
    `topM = craftAirThicknessM(ring)` (`30 km` at `1 g`, derived solely from existing
    `RingSpec` fields `atmosphere.density`, `gravityG`, and `rimWallHeightM`).
  - Returns exact `0` for `heightM >= topM`; below `topM`, evaluates
    `ring.atmosphere.density * Math.exp(-Math.max(0, heightM) / scaleHeightM)` multiplied by
    a smooth cubic Hermite taper from `1` to `0` across the top `15%` (`[0.85 * topM, topM]`).
- `rotatingFrameAccel(radiusM, omega, heightM, velS, velH, out)`:
  - In the right-handed `(s, u, h)` basis, the ring rotates with angular velocity vector
    `ω = (0, -omega, 0)` so the inner floor at `R = (0, 0, -r_eff)` moves at
    `ω × R = (+omega * r_eff, 0, 0)` (`+s`, spinward).
  - With `r_eff = Math.max(MIN_AXIS_CLEARANCE_M, radiusM - heightM)` and inertial tangential
    speed `v_theta = omega * r_eff + velS`:
    - `aS = 2 * omega * velH + (velS * velH) / r_eff` (ascending toward the axis drifts
      spinward `+s`; descending lags anti-spinward `-s`).
    - `aU = 0` (motion parallel to the ring axis experiences zero Coriolis force).
    - `aH = -(v_theta * v_theta) / r_eff` (computed directly from `v_theta` rather than
      cancelling expanded terms so anti-spinward flight at `velS = -omega * r_eff` lands on
      exact `0` outward acceleration without sign jitter; spinward flight `velS > 0` increases
      apparent weight).
  - Datum-arc rate is `dsDatum / dt = (radiusM / r_eff) * velS`, wrapped into
    `[0, TILE_BASE_M)` via `wrapPos` / `normalisePos` on every substep.
- `createCraftState(pos: RingPos, circumferenceM: number, tier?: CraftTier): CraftState`.
- `stepCraft(state: CraftState, ring: RingSpec, ground: Ground | null, water: Water | null, controls: Readonly<CraftControls>, dtS: number, tuning?): CraftState`:
  - Mutates `state` in place (zero per-tick heap allocations on the steady path).
  - Sanitises non-finite `controls` values to `0` / `false` and ignores `dtS <= 0` or
    non-finite `dtS`.
  - Queries `ground.heightAt(pos.ts0, pos.s, pos.u)` (unconditionally when `ground` is
    non-null so custom elevated test grounds never bypass collision clamping) and
    `water.waterAt(pos.ts0, pos.s, pos.u)` when `water` is non-null; takes
    `supportH = Math.max(groundH, sample.surfaceM)` and sets `overWater = true` whenever
    `isSurfaceWater(sample.kind) && sample.depthM > 0 && sample.surfaceM >= groundH`.
  - Uses explicit RK2 (midpoint) integration with adaptive fixed substepping (capped cleanly,
    e.g. `1..16` substeps per tick driven by hover natural frequency `ω_n * subDt <= 0.25`
    and angular arc step `|velS| * subDt / r_eff <= 0.002`) so hover suspension stays stable
    and unpowered vacuum ballistic arcs conserve specific angular momentum
    `L = r_eff * (omega * r_eff + velS)` and specific kinetic energy
    `E = 0.5 * (v_theta^2 + velU^2 + velH^2)`.
  - Clamps `pos.h` to `[supportH + minClearanceM, maxH]` (zeroing outward velocity into the
    surface on touchdown without explosive bounce) and `pos.u` symmetrically inside the rim
    wall margin (zeroing outward `velU` on wall contact).
  - Respects heading frame matching `packages/sim/src/player/system.ts`: forward horizontal
    unit `(cos(yaw), sin(yaw))`, strafe `(-sin(yaw), cos(yaw))`.

### Auto-discovered sim system & runtime API (`state.ts`, `system.ts`)

- `system: System` in `packages/sim/src/craft/system.ts` with `name: 'craft'`, **`order: 120`**
  (after `clock` `0`, `water` `50`, `fly` `100`, `player` `110`; before `survey` `200`).
- Per-world state held in a `WeakMap<World, CraftRuntime>` (matching `water/state.ts` and
  `player/system.ts` — zero edits to `World`).
- Fast-path guard: if `!world.flags.has(CRAFT_FLAG)` or `!world.ring`, return immediately
  with zero allocations.
- Mode cooperation without editing `fly/system.ts` or `player/system.ts`:
  - While `world.view.mode === 'fly'` or `world.path !== null`, pause craft integration,
    clear `boostActive`, and record `hasLastEye = false` so debug fly camera and scripted
    camera paths always keep full authority (`wheelAccum` remains exclusively owned by
    `fly/system.ts`).
  - When `mounted` (`'flycycle'` or `'ship'`) and `world.view.mode === 'walk'`: compare
    `world.view.prev` against `rt.lastEyePos` via `deltaPosS` (plus `u` and `h`) to detect
    genuine external `teleport()` or `setRing()` calls (note `player/system.ts` clamps
    `view.prev.h` only when `rawFootH < groundH`; since mounted clearances remain strictly
    above `groundH` once mounted — ensure `rt.lastEyePos` is tracked in craft space and
    restore `view.prev` from `rt.lastEyePos` whenever `player/system.ts` lifted it — craft
    steps strictly from `rt.state.pos`, overwriting `world.view.pos` with craft eye height
    and recording `rt.lastEyePos` without double-integrating walking motion). On `dismountCraft`,
    place the player eye cleanly at `max(supportH, state.pos.h) + EYE_HEIGHT_M`, flag
    `discontinuity = true`, and allow `player/system.ts` to re-sync seamlessly on the next
    tick via its existing `posChangedExternally` guard.
  - When `tier === 'suit'` and `world.view.mode === 'walk'`:
    - **Double-jump arming (`wasAirborne`):** because `player/system.ts` runs `stepCapsule`
      at `order: 110` and sets `capsule.grounded = false` on the grounded jump tick itself
      (`packages/sim/src/player/capsule.ts:213-216`), track a per-world `wasAirborne: boolean`
      latch in `CraftRuntime` (cleared to `false` on mount/dismount, ring change, teleport,
      mode exit, or whenever `getPlayerState(world)?.grounded !== false`, and armed to `true`
      only at the *end* of a completed `'walk'` tick whose capsule is airborne). Trigger the
      suit dash only when `rt.wasAirborne` is already `true` **and**
      `discretePressCount(input, INPUT_BUTTONS.jump, 'jumpPresses') > 0` while
      `getPlayerState(world)?.grounded === false`, so an ordinary grounded jump never consumes
      charge or fires a dash.
    - **Velocity-preserving airborne handoff (`suitDashActive`):** do **not** apply per-tick
      position offsets directly on top of `player/system.ts`'s `view.pos` while expecting the
      capsule to keep integrating, because `player/system.ts:229-245` detects external
      `view.pos` writes as teleports on the next tick and calls `resetCapsule`
      (`packages/sim/src/player/capsule.ts:155-177`), wiping `velS`/`velU`/`velH` to `0`.
      Instead, on dash ignition (before `craft` has mutated `view.pos`, so the capsule still
      holds its exact live jump/fall velocity), copy the player's foot position
      (`view.pos.h - EYE_HEIGHT_M`) and `(capsule.velS, capsule.velU, capsule.velH)` from
      `getPlayerState(world)` into `rt.state`, add the heading dash impulse and upward
      `SUIT_DASH_UP_MPS` kick, and set `rt.suitDashActive = true`. While `rt.suitDashActive`
      is `true`, `craft/system.ts` takes temporary sole kinematic ownership of the airborne
      arc using the same `rt.lastEyePos` vs `view.prev` external-teleport guard as mounted
      craft (sweeping solid movement with `ground.sweepCapsule` when `ground` is non-null,
      restoring `view.prev` if `player/system.ts` clamped it, and ignoring `player`'s
      intermediate `order: 110` step so `resetCapsule` never wipes airborne velocity
      mid-dash). On touchdown (`rt.state.grounded === true`), clear `rt.suitDashActive = false`
      and `rt.wasAirborne = false` with `world.view.pos.h = rt.state.pos.h + EYE_HEIGHT_M` so
      `player/system.ts` re-syncs cleanly onto grounded rest on the next tick. When
      `!rt.suitDashActive`, leave `world.view.pos` untouched bit-for-bit.
- Note for future follow-up: if profiling later shows the bypassed `player/system.ts` tick
  overhead matters during high-speed mounted flight — or if suit boost later needs to fold
  directly inside `stepCapsule` without temporary handoff — land a small prerequisite/follow-up
  PR editing `packages/sim/src/player/system.ts` (e.g. an `isCraftControlled(world)` guard or
  impulse hook) once Wave 11 `sim-digging` hooks settle.
- Public runtime helpers re-exported from `packages/sim/src/index.ts`:
  - `CRAFT_FLAG`, `DEFAULT_CRAFT_TUNING`, `airDensityAt`, `craftAirThicknessM`,
    `createCraftState`, `ringGravityMps2`, `ringOmegaRadS`, `rotatingFrameAccel`, `stepCraft`
  - `getCraftState(world: World): Readonly<CraftState> | null`
  - `isCraftMounted(world: World): boolean`
  - `setCraftTier(world: World, tier: CraftTier): void` (emits `obs.event('craft.tier', ...)`
    on change; dismounts if `'none'` or `'suit'`, mounts if `'flycycle'` or `'ship'`)
  - `mountCraft(world: World, tier: MountedCraftTier): void`
  - `dismountCraft(world: World): void`
  - `setCraftGround(world: World, ground: Ground | null): void` (test/host override; `null`
    falls back to `getPlayerGround(world, ring)`)
  - All exported TypeScript types (`CraftControls`, `CraftState`, `CraftTier`,
    `CraftTierParams`, `MountedCraftTier`).

## Steps

1. Write unit tests first (`packages/sim/src/craft/physics.test.ts`,
   `packages/sim/src/craft/step.test.ts`, and `packages/sim/src/craft/system.test.ts`)
   covering:
   - `ringOmegaRadS` and `ringGravityMps2` matching the five `docs/design/01-physics-and-scale.md`
     reference presets (`bishop`, `small`, `tuned`, `orbital`, `great`), plus safe fallback
     on non-positive/non-finite `gravityG` and `spinMps`.
   - `craftAirThicknessM` and `airDensityAt`: matches `ringAirThicknessM`
     (`30_000 / max(0.1, g)`, capped at `max(100, rimWallHeightM * 0.95)` = `30 km` at `1 g`
     with tall rims), exact `0` on vacuum rings (`atmosphere.density = 0`), monotonic decay
     with altitude, smooth cubic Hermite fade to exact `0` at `topM`, and inverse `gravityG`
     scaling.
   - `rotatingFrameAccel` signs in `(s, u, h)`: spinward (`velS > 0`) yields heavier outward
     acceleration (`|aH| > g`); anti-spinward (`velS = -omega * r_eff`) yields exact `aH = 0`
     (`effectiveG = 0`); ascending (`velH > 0`) drifts spinward (`aS > 0`); descending
     (`velH < 0`) lags anti-spinward (`aS < 0`); axial velocity `velU` creates zero Coriolis
     acceleration (`aU = 0`).
   - Vacuum ballistic conservation on a `bishop` ring (`velS = -0.5 * v_spin`, initial climb
     `velH = 200 m/s`, `600` ticks at `1/60 s`, thrust off): relative drift of specific
     angular momentum `L = r_eff * (omega * r_eff + velS)` and specific kinetic energy
     `E = 0.5 * (v_theta^2 + velU^2 + velH^2)` both stay `< 1e-4`.
   - Great-ring seam and precision wrap: stepping a `ship` across `ts0 = 0` in both `+s` and
     `-s` directions and far from origin (`ts0 = 1.5e10`) keeps `0 <= pos.s < 64`, preserves
     exact step travel measured by `deltaPosS`, and produces zero `NaN` values.
   - Rim-wall axial clamping (`|pos.u| <= widthM / 2 - RIM_MARGIN_M`) and axis singularity
     guard (`pos.h <= radiusM - MIN_AXIS_CLEARANCE_M`).
   - Flycycle hover over stepped terrain and over surface water (`Water` with `kind: 'lake'`
     and `'river'`, verifying hover tracks `surfaceM` rather than sinking to the bed while
     ignoring non-surface `'groundwater'`), ridge-hop clearance, boost capacitor drain /
     delay / recharge, and `reducedMotion` roll attenuation (`|rollRad|` strictly smaller and
     `<= 0.22 rad`).
   - Personal ship transition: drag-limited cruise inside `rho ~ 1` atmosphere vs sustained
     drag-free acceleration above `topM`, immediate drag-free thrust on a vacuum ring, and
     speed clamping at `max(2_000, 1.05 * v_spin)`.
   - Suit boost: untouched walk and `Shift`-sprint; an initial grounded jump press (where
     `stepCapsule` flips `grounded` to `false` on the same tick at `order: 110`) does **not**
     spend capacitor charge or fire the dash; a second jump press on a subsequent airborne
     tick (once `wasAirborne` is armed) seeds from live capsule `(velS, velU, velH)` rather
     than resetting them to `0`, carries the full airborne arc across multiple ticks without
     velocity wipe from `player/system.ts`'s `resetCapsule`, respects recharge cooldown, sweeps
     against `ground`, and hands cleanly back to `player/system.ts` on touchdown at
     `groundH + EYE_HEIGHT_M`.
   - `system.ts` via `stepWorld` and `discoverSystems`: system discovered at `order: 120` with
     no duplicate name; completely inert (bit-identical `view.pos` and `getCraftState(world) === null`)
     when `'craft'` flag is absent; yields cleanly to `'fly'` mode (including `flyToggle`
     and `wheelAccum`) and active `world.path`; re-syncs cleanly with `discontinuity = true`
     on external `teleport()`, `setRing()`, `mountCraft()`, and `dismountCraft()`; emits only
     lifecycle `obs.event` entries on transitions; survives `NaN` / `Infinity` inputs and
     `dtS <= 0` without corrupting state.
   - Performance guard test: measure steady-state `stepCraft` wall-clock time per tick for
     both `flycycle` and `ship` over 10,000 ticks (budget: `< 0.10 ms` per tick inside
     `FRAME_BUDGET_MS.sim = 2 ms`; fail the Vitest guard only at `10× = 1.0 ms` per
     `AGENTS.md` Rule 9, printing the measured mean in microseconds).
2. Implement `types.ts`, `tuning.ts`, `physics.ts`, `step.ts`, `state.ts`, and `system.ts`
   under `packages/sim/src/craft/`.
3. Add additive re-exports to `packages/sim/src/index.ts`.
4. Run `pnpm --filter @arcward/sim test`, `pnpm --filter @arcward/sim typecheck`,
   `pnpm --filter @arcward/sim lint`, and `pnpm check`; verify existing `sim` tests
   (including `player`, `fly`, `water`, `survey`, and `worker`) remain unchanged and green.
5. Write `docs/log/YYYY-MM-DD-sim-flycycle-and-boost.md` recording the measured `stepCraft`
   CPU times, vacuum conservation drift errors, and any tuning notes.

## Definition of done

- All new unit tests in `packages/sim/src/craft/*.test.ts` and all existing `@arcward/sim`
  tests pass deterministically with zero `NaN` / non-finite outputs across abrupt input and
  ring-preset sweeps.
- Vacuum ballistic arc test on `bishop` holds both angular-momentum and kinetic-energy
  relative drift `< 1e-4` over 600 ticks, and `great`-ring seam wrap preserves `deltaPosS`
  accuracy with `0 <= pos.s < 64`.
- Steady-state `stepCraft` median/mean CPU time is `< 0.10 ms` per tick (measured and logged
  in `docs/log/YYYY-MM-DD-sim-flycycle-and-boost.md`; Vitest assertion threshold set to
  `10× = 1.0 ms`).
- Default sessions without `?flags=craft` behave bit-identically with zero craft state
  allocated.
- `view.mode === 'fly'`, `wheelAccum`, and scripted paths (`world.path`) keep uninterrupted
  precedence even when `?flags=craft` is enabled.
- Code switches purely on `RingSpec` numerical fields (no checks against literal `ringClass`
  strings) and enforces first-person-only invariants (no third-person offset/orbit camera).
- Changes stay strictly within `packages/sim/src/craft/**`, additive re-exports in
  `packages/sim/src/index.ts`, and the session log — zero edits to `packages/core`,
  `packages/input`, `packages/transport`, `packages/sim/src/player/**`,
  `packages/sim/src/fly/**`, or `pnpm-lock.yaml`.
- `pnpm check` passes cleanly.

## Out of scope

- Shared cross-thread contract changes (`contract-craft`: `INPUT_BUTTONS` mount/tier/boost
  bits, dedicated `ViewMode`, `ViewSnapshot` roll angle & TAA discontinuity bit, or
  `SimToMain` craft telemetry message).
- Interactive web shell wiring (`apps/web/src/flags/craft.ts`), key bindings, gamepad curves,
  and HUD telemetry gauges (speed, altitude AGL, effective `g`, boost capacitor, anti-spin
  unloading indicator).
- First-person vehicle visuals (flycycle handlebars/windscreen silhouette, ship canopy frame,
  thruster wake/dust over terrain and water spray, motion lines / shock cone, high-speed
  atmosphere entry tint).
- Third-person chase cameras (ruled out by decision `2026-12-08-first-person-camera`).
- Procedural craft audio (hover hum, thruster whine, boost roar, vacuum muffling to cockpit
  transmission).
- Fixed ring transit, vacuum tubes, rim-wall transports, and portal gates
  (`docs/design/13-fast-travel.md`), and leaving the ring over a rim wall or past the axis
  (`docs/design/29-leaving-the-ring.md`).
- Crafting, unlocking, fuel economy, saddlebag storage, hull damage, collision destruction,
  or multiplayer vehicle ownership/replication (`docs/design/22-multiplayer.md`).
- Touching `docs/tasks/sim-flycycle-and-boost.md` itself or closing `#331` — reference
  `Refs #331` until follow-up contract, web/HUD, render, and audio tasks land.
