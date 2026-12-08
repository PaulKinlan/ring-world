# 2026-12-08 — Task spec: `sim-flycycle-and-boost`

- **Agent:** Antigravity `gemini-pro-next` (`player-controller`)
- **Branch:** `antigravity/docs-sim-flycycle-spec`
- **Reference:** `Refs #331` (enhancement proposal: flycycle / personal craft / boost traversal)

## What I did

Authored [docs/tasks/sim-flycycle-and-boost.md](../tasks/sim-flycycle-and-boost.md) (M2,
wave 11, `packages/sim`, size `M`, `critical_path: false`) following
[docs/tasks/README.md](../tasks/README.md) and scoped strictly to
`packages/sim/src/craft/**` plus additive re-exports in `packages/sim/src/index.ts` behind
`?flags=craft`, with zero `packages/core` or sibling-system modifications required for v1.

## Facts and formulas verified against the repo

- **Dependencies:** `depends_on: [core-contracts, ringspec, sim-core, player-controller, sim-water]`
  — all five tasks exist in `docs/tasks/` and are merged on `main`.
- **Sim contracts and layer:** Verified `@arcward/sim` is Layer 5 (`packages/sim/AGENTS.md`,
  `packages/sim/package.json` — does not depend on `@arcward/detmath`), auto-discovers
  `packages/sim/src/*/system.ts` via `import.meta.glob` (`packages/sim/src/core/systems.ts`),
  applies pointer look centrally via `applyLook` (`packages/sim/src/core/sim.ts:62`), and runs
  existing systems at orders `clock: 0`, `water: 50`, `fly: 100`, `player: 110`, `survey: 200`
  (assigning `craft` to `order: 120`).
- **Atmosphere fields on `RingSpec`:** Verified `packages/core/src/ring-spec.ts` provides
  `atmosphere.density`, `gravityG`, and `rimWallHeightM` (no `airThicknessM` field), and
  aligned the drag slab lid (`craftAirThicknessM`) with the existing `ringAirThicknessM`
  derivation in `packages/render/src/sky/geometry.ts:15,102-106` (`AIR_THICKNESS_1G_M = 30_000`,
  `topM = min(30_000 / max(0.1, gravityG), max(100, rimWallHeightM * 0.95))` = `30 km` at
  `1 g` with tall rims, mirrored locally to preserve Layer-5 package isolation) so ship drag
  reaches exact `0` at the rendered atmosphere edge with no branching on `ring.ringClass`.
- **Suit-boost cooperation with `player/system.ts` & `capsule.ts` (r2 review fixes):**
  Verified `stepCapsule` (`packages/sim/src/player/capsule.ts:213-216`) clears `grounded` on
  the grounded jump tick itself (so `craft` at `order: 120` gates suit dash on a prior-tick
  `wasAirborne` latch) and `player/system.ts:229-245` resets capsule velocity via
  `resetCapsule` (`capsule.ts:155-177`) on external `view.pos` changes (so `suitDashActive`
  seeds from live capsule velocity at ignition and holds temporary sole kinematic ownership
  via `ground.sweepCapsule` until touchdown, matching the mounted-craft handoff; upward boost
  uses constant launch velocity `SUIT_DASH_UP_MPS` per `capsule.ts:195`).
- **Gravity and spin presets (`G0 = 9.80665 m/s^2`, `packages/ringspec/src/constants.ts:6`):**
  Verified against `packages/content/src/ring-classes/*.json` and
  `docs/design/01-physics-and-scale.md` via `v = sqrt(G0 * r)`, `omega = v / r`,
  `T = 2 * pi * r / v`:
  - `bishop` (`1,000 km`): `3,131.6 m/s`, `3.1316e-3 rad/s`, `33.4 min`
  - `small` (`5,000 km`): `7,002.4 m/s`, `1.4005e-3 rad/s`, `74.8 min` (`75 min` rounded in `01`)
  - `tuned` (`100,000 km`): `31,315.6 m/s`, `3.1316e-4 rad/s`, `334.4 min` (`5.6 h`)
  - `orbital` (`1,860,000 km`): `135,056.9 m/s`, `7.2611e-5 rad/s`, `1,442.2 min` (`24.0 h`)
  - `great` (`153,000,000 km`): `1,224,915.3 m/s`, `8.0060e-6 rad/s`, `13,080.2 min` (`9.1 d`)
- **Rotating-frame cylindrical kinematics:** In the right-handed `(s, u, h)` basis
  (`packages/core/src/coords.ts:31`, `+s` spinward, `+u` across ring, `+h` inward toward
  axis), `omega_vec = (0, -omega, 0)` yields `a_s = 2 * omega * velH + (velS * velH) / r_eff`,
  `a_u = 0`, and `a_h = -(omega * r_eff + velS)^2 / r_eff`, conserving
  `L = r_eff * (omega * r_eff + velS)` and
  `E = 0.5 * ((omega * r_eff + velS)^2 + velU^2 + velH^2)` exactly in unpowered vacuum
  flight (verified algebraically: `dL/dt = 0`, `dE/dt = 0` with `dr_eff/dt = -velH`).
- **Constraints honored:** First-person only (`2026-12-08-first-person-camera`), open ring
  classes (`2026-12-08-open-ring-classes`), Vitest wall-clock guard at `10×` budget
  (`AGENTS.md` Rule 9: `< 0.10 ms` budget, `1.0 ms` test ceiling), and `#331` kept open via
  `Refs #331`.

## Verification

- `node tools/check/src/cli.ts` — PASS (`repo checks passed: layers, imports, determinism, task files, wgsl`).
- `pnpm -s tasks` — PASS (`sim-flycycle-and-boost [M]` parsed with valid dependency list `[core-contracts, ringspec, sim-core, player-controller, sim-water]`; shows `wait` offline without `--gh`, matching merged peers).
- Verified `G0` is internal to `packages/ringspec/src/constants.ts` (not re-exported from `packages/ringspec/src/index.ts`), so the spec directs implementation to reuse `STANDARD_GRAVITY_MPS2` (`9.80665 m/s^2`) exported from `packages/sim/src/player/capsule.ts:17` alongside `EYE_HEIGHT_M = 1.65` (`capsule.ts:35`).
- No source code or runtime packages changed; `0` GPU tests needed.

## Follow-ups

- Once this spec lands on `main`, open a tracking `task` issue (linking
  `docs/tasks/sim-flycycle-and-boost.md` and `#331`) before claiming implementation.
- Separate follow-up specs for `contract-craft` (input bindings, roll angle & discontinuity
  snapshot fields), web flag/HUD wiring, first-person craft framing/VFX, and procedural craft
  audio.
