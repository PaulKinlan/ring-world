# 2026-12-09 — World Lab v2: O'Neill Option B Banded Preset, Pluggable Generators & Rotational Physics Readout

- **Tool / Model:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-world-lab-v2`
- **Track:** `#2219` World Lab v2 (`packages/ui/src/panels/world-lab/**` + `apps/web/src/world-lab/**`)

## What changed

- `packages/ui/src/panels/world-lab/types.ts` & `public.ts`:
  - Added 1-click **Island Three · Banded** preset (`id: 'island-three-banded'`, `ends: 'caps'`, `bands: 6`, `generator: 'oneill-banded-v1'`, `R = 3.2 km`, `W = 32 km`, `C = 20,480 m`, `1.00 g`) alongside Open Ring, Island Three · Continuous, and Rama (`0.70 g`).
  - Expanded `WORLD_LAB_DEFAULT_GENERATORS` to all 5 pluggable generators (`ring-v1`, `oneill-habitat-v1`, `oneill-banded-v1`, `archipelago-v1`, `canyon-rift-v1`) with one-line terrain descriptions and dynamic band toggle synchronization.
  - Added pure IEEE-754 `computeCylinderPhysicsReadout()` and `formatCylinderPhysicsReadout()` deriving rim gravity `g_0`, cylinder diameter `2R`, rim spin speed `v_rim`, rotation period `T`, and `0g` axis altitude `R` directly from `RingSpec` (`specPhysics`) or preset geometry (returning `null` for open rings; zero extra package imports).
- `packages/ui/src/panels/world-lab/panel.ts`:
  - Renders the 4th `Island Three · Banded` preset card, all 5 pluggable generator options, the live **Cylinder Rotational Physics** readout section (visible when `ends === 'caps'`, WCAG 2.2 AA `>= 4.5:1`, zero `innerHTML`, `forced-colors` safe), and capture-phase `Escape` dismissal restoring focus cleanly.
- `apps/web/src/world-lab/boot.ts`:
  - Publishes live `specPhysics` from `app.spec` (`ends`, `radiusM`, `widthM`, `gravityG`, `spinMps`, `rotationS`) in `WORLD_LAB_EVENT` with zero extra imports.
- Updated Node & Chromium tests across `packages/ui/src/panels/world-lab/{panel.test.ts,panel.browser.test.ts}` and `apps/web/src/world-lab/boot.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`14/14`)
- `biome check` (`7` files): PASS (`0` issues, `0` warnings)
- `tsc --noEmit` (`packages/ui`, `apps/web` browser & node): PASS (`0` errors)
- `@arcward/ui` Node (`world-lab`, `workbench`): **2/2 files, 9/9 PASS**
- `@arcward/ui` Chromium (`world-lab/panel.browser.test.ts`): **1/1 PASS** (WCAG AA `>= 4.5:1` on trigger & physics readout, 1-click Banded preset, all 5 generators, live rotational physics readout, capture-phase `Escape` close)
- `@arcward/web` Node (`world-lab/boot`, `flag-hub/catalog`, `skeleton/bundle-diet`): **3/3 files, 8/8 PASS**
- `vite build apps/web`: PASS
