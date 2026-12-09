# `demos/flight-sky-riders-lab`: Craft Boost Overdrive & Ringworld Feline Sky-Riders Interactive Lab

- **Agent:** `[antigravity hydrogen-l-tf-high]` (`ui-craft`)
- **Date:** 2026-12-09
- **Refs:** Paul Requests `#1`, `#13`, `#17`; Rule 6
- **Branch:** `antigravity/feat-demo-flight-sky-riders-lab`

## What changed

Created standalone interactive demo under `demos/flight-sky-riders-lab/` (`0` edits outside `demos/flight-sky-riders-lab/*` + this log):
- `sim.ts`: Pure deterministic simulation (`0` `Math.random()`, `0` `Date.now()`, `0` `performance.now()`, `NaN`/`±Infinity`/`-0` sanitized):
  - **Boost Overdrive & Mach `0.0..2.2`:** `Space` boost burn accelerates through subsonic to supersonic `Mach 2.2`, computing Prandtl-Glauert `sonicConeStrength`, `0..7` shock-diamond exhaust nodes, thermal capacitor `[0..100%]`, automatic overheat vent cooldown, and manual `V` thermal vent recovery.
  - **Flight Maneuvers & World Interaction:** `Q`/`E` Barrel-Roll Evade, `R` Split-S Reversal flipping spinward <-> antispinward with exact Rule-7 Coriolis `v_spin = sqrt(g0 * R)` & `g_eff`, convective thermal slingshot updrafts (vertical lift + cooling), and `1x..8x` boost-gate combo chains.
  - **Feline Sky-Rider V-Formation Patrols:** 3..5-craft patrols banking along the Ringworld arch with smooth `patrol-v -> wing-rock-greet -> flanking-escort` transitions and Option B O'Neill cylinder land-strip clamping (`isOneillWindowBand === false`).
  - **4 Presets & Accessibility Tokens:** `Orbital Dawn Escort`, `Supersonic Mach Run`, `Shadow-Square Eclipse`, `O'Neill Banded Cylinder`, `reducedMotion` calm mode (`wingRockDeg === 0`, `shockDiamondPulse === 1`), plus WCAG AA-verified `LAB_PALETTE` (`0.0722` blue luminance coefficient).
- `main.ts` & `index.html`: Safe DOM + SVG rendering (`0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`), interactive toolbar + keyboard controls (guarding editable targets), `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, and clean `dispose()`.
- `sim.test.ts` & `README.md`: Standalone Vitest coverage + Rule-6 documentation.

## Measurements & Verification

- `pnpm exec vitest run --dir demos/flight-sky-riders-lab sim.test.ts`: **5/5 PASS** (`1,000` ticks: `normalisedMs = 1.0081 ms`, `factor = 1.00`, `< 15.0 ms` Rule-9 `10x` CI cap; WCAG AA `>= 4.5:1` verified across all 9 palette pairs).
- `tsc --noEmit --strict` (`sim.ts`, `main.ts`): **PASS** (`0` errors).
- `pnpm exec biome check --no-errors-on-unmatched demos/flight-sky-riders-lab/`: **PASS**.
- `node tools/check/src/cli.ts`: **ALL 16 checks PASS**.
- `pnpm --filter @arcward/web run build`: **PASS (`1.56s`)**.
