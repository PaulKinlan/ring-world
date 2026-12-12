# 60. The hull walk (idea G10)

Status: **built behind `?flags=hull-walk` (`#4951`, `#4952`, `#4953`, `#4954`).** Idea G10 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

### As built

- **`worldgen-hull` (`#4951`, `packages/worldgen/src/hull/`):**
  - `hullHatches(ctx, sector)` and `hullHatchesNear(ctx, pos, radiusM)` generate sparse airlock hatches on exact `512 m` Builders' undercroft junctions, verified live via `caveSampleInto(...)` (`carveM > 0 && kind === 'undercroft'`) and excluded from O'Neill Option B glass window strips. Super-cells scale to `<= 4×4` per sector across all 5 ring classes (`small` through `great`) for constant-time sector queries.
  - `hullSurface(ctx, pos, detail)` and zero-allocation `hullSurfaceInto(ctx, pos, detail, out)` synthesize the cylindrical outer-hull deck datum (`< foundationHeightAt` everywhere) with `512 m` primary girders, `64 m` secondary cross-ribs, `32 m` modular deck plates, raised bolted patch bays, `2,048 m`-lattice meteorite impact scars, `1,024 m`-lattice glowing thermal radiator louver fields, rim-wall buttress roots (`|u| >= 0.86 * halfWidthM`), sea spill-pipe vents strictly beneath deep interior seas (`heightAt < waterLevelM - 2`), airlock hatch collars, O'Neill Option B `'window-frame'` mullions, boot `grip`, `roughness`, `emissive`, and outward-pointing unit normals `(normalS, normalU, normalH)` that wrap seamlessly across `s = 0`.
  - `hullFeaturesInSector(ctx, sector)` and `hullFeaturesNear(ctx, pos, radiusM)` expose balanced notable hull features (`<= 24` per sector) for the survey & field guide.
  - Standalone workbench at `packages/worldgen/workbench/hull.html` (linked from `packages/worldgen/workbench/index.html`).
- **`sim-hull-walk` (`#4952`, `packages/sim/src/hull-walk/`):**
  - Outside a hatch the player walks on worldgen's `hullSurfaceInto` under the exact outward spin gravity (`rotatingFrameAcceleration`, `(omega * r + vS)^2 / r` with `r = R - h`). Magnetic boots hold at walking pace (`2.4 m/s`) on every metal surface; jumping, running, a step over a gap or a glass strip, or spin above the clamp rating lets go (`released` event with the reason).
  - A released body follows the closed-form force-free path read back into the ring frame (checked against RK4 to under a millimetre from `R = 3.2 km` to `1.5e11 m`). HU1 as built: the tether catches at `120 m` or `8 s` (`32 m` / `2.5 s` with reduced motion) and reels the player back to the last hatch passed (`tetherReturn` engaged / arrived).
  - State lives in a `WeakMap<World, ...>`, so the sim costs nothing until `?flags=hull-walk` and a hatch are used.
- **`render-hull` (`#4953`, `packages/render/src/hull/`):**
  - `HullPass` (`order: 760`, lazy behind `?flags=hull-walk`) ray-traces the outer deck ribs/plates/scars/radiators/hatches, rim walls, lit far ring, star past the rim walls, and starfield; `packages/render/src/worker.ts` forwards `setHullView` directly to the active `HullPass`.
- **`web-hull-walk` (`#4954`, `apps/web/src/hull-walk/`, `apps/web/src/flags/web-hull-walk.ts`):**
  - Airlock hatch cycle (`seal` -> `depressurise`/`repressurise` -> `open`; `3.0 s` standard, `0.9 s` reduced motion), pure-DOM `role="status"` tether indicator, Canvas 2D comfort floor grid & fixed artificial horizon (`z-index: 6`), and live worker wiring over `@arcward/core`'s `hullWalk` / `hullWalkState` / `setHullView` messages (`PR #5192`). Reduced motion (`data-aw-reduced-motion` / `prefers-reduced-motion` / stored override) shortens the fall (`32 m` / `2.5 s` / `1.2 s`) and removes camera roll (`0 rad`).

## What the player gets

Deep in the undercroft there is a hatch the builders left. Cycle through it and you are outside, standing on the underside of the world with your boots holding you to the hull and the whole sky of stars below your feet. Spin wants to fling you off. Walk the ribs and scars of the hull. Let go, and you fall away from the ring until the tether catches.

## How it works

- The foundation cannot be dug through (`2026-12-07-digging-and-building`). The way out is a generated hatch in the builders' undercroft, reached through caves or digging down to it.
- Outside, the ring's spin gravity points away from the hull. The player walks on what is, from inside, the ceiling. Boots hold while moving slowly; running, jumping or a long step over a gap lets go.
- Letting go is not death. The player drifts away along the true path a released object takes, sees the ring recede, and a tether or the suit brings them back to the last hatch.
- The hull is its own generated surface: structural ribs, patch plates, impact scars, radiator fields, the roots of the rim walls, spill pipes venting from the seas above.
- There is no air: no haze, hard shadows, the star hidden by the ring itself except near the rim, and the far side of the ring seen from outside.
- It is a first step into the M6 work on leaving the ring, and uses the system space code that exists behind flags.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/sim/src/system-space`, `apps/web/src/system-space`, `packages/render/src/system-space`.
- Design 16 (undercroft), 29 (leaving the ring), `packages/sim/src/cylinder-physics` and the exact spin frame work.
- Decision `2026-12-07-digging-and-building`.

## Limits and risks

- Comfort: hanging over an endless drop with inverted gravity is exactly what some players cannot bear. A comfort setting keeps a visible floor grid and a fixed horizon, and reduced motion shortens the fall.
- It is M6 work. It is planned here so it has a home, and nothing starts before M4.
- A whole new surface to generate and draw; sized L in total and split into four tasks.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| HU1 | What happens when you fall | A tether catches you and returns you to the hatch |
| HU2 | Anything to do out there | Sights and survey entries at first; hull repairs (design 55) later |

## Flag and tasks

Flag: `?flags=hull-walk`. 4 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `worldgen-hull` | `packages/worldgen` | M | 4 | Hatches in the undercroft and the generated underside of the ring |
| `sim-hull-walk` | `packages/sim` | M | 4 | Walking the underside: boots, letting go and the tether |
| `render-hull` | `packages/render` | M | 4 | Draw the hull and the sky from outside the ring |
| `web-hull-walk` | `apps/web` | S | 4 | Through the hatch and back, with the comfort settings |

## When

Group 4, "later": waits for M6 or for the platform. Tasks in an earlier group can start earlier, as the table shows.
