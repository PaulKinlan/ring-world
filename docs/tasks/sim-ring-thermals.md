---
id: sim-ring-thermals
title: "Ringworld-native thermal physics: terminator surfing, builder spire uplifts, rim-cascade mist thermals, and variometer HUD (#173)"
milestone: M2
wave: 14
package: packages/sim
owns:
  - packages/sim/src/thermals/**
  - packages/sim/src/index.ts                 # additive re-exports only
  - packages/ui/src/panels/thermals/**        # dormant lift-variometer pill unless ?flags=ring-thermals is active
  - packages/ui/src/index.ts                  # additive re-exports only (RING_THERMALS_* events & types)
  - packages/ui/src/mount.browser.test.ts     # additive 'thermals' discovery entry only
  - apps/web/src/thermals/**                  # main-thread deterministic variometer sampler, KeyL toggle, panel bridge
  - apps/web/src/flags/ring-thermals.ts
  - apps/web/src/flags/ring-thermals.test.ts
  - apps/web/src/flags/ring-thermals.browser.test.ts
depends_on:
  - light
  - sim-flycycle-and-boost
  - sim-water
  - worldgen-notable-features
  - ui-adaptive-scrim
critical_path: false
size: M
design:
  - 01-physics-and-scale.md
  - 02-star-and-day-night.md
  - 13-fast-travel.md
  - 21-player-movement-and-camera.md
  - 23-weather-atmosphere-water.md
  - 30-accessibility.md
  - 35-water.md
---

## Goal

Bring ringworld-native atmospheric soaring and thermal physics (`#173`, `docs/design/13-fast-travel.md`, `docs/design/21-player-movement-and-camera.md` MV2 glider, `docs/design/23-weather-atmosphere-water.md`, and `docs/design/35-water.md` WA4) into Arcward behind `?flags=ring-thermals`. Rather than generic planetary trade winds — which a flat-floor spinning ring does not have (`23-weather-atmosphere-water.md`) — v1 models the three deterministic updraft engines unique to a ringworld:

1. **Terminator Thermal Surfing:** strong buoyant updrafts along dawn penumbra bands (and cooling sink along dusk edges) driven directly by `@arcward/light`'s `lightAtInto` and `duskDurationS` across all three light schemes (`squares` shadow plates, `orbital` horizons, and `artificial` segment boundaries), scaled by exact atmospheric density (`airDensityAt`).
2. **Builder Spire Uplift Columns:** tall vertical thermal/EM hoist columns (`1.2–3.5 km`) anchored to prominent `'peak'` and `'ridge'` notable landmarks from `@arcward/worldgen`'s `featuresNear`, lifting airborne explorers and gliders above the haze layer for long-range vista scouting, attenuated by `spec.condition` on failing/wrecked rings (`02-star-and-day-night.md`).
3. **Rim-Cascade & Waterfall Mist Thermals:** deterministic buoyant mist plumes rising along the rim-wall cascade belt (`35-water.md` WA4, gated by `spec.oceanFraction` and `spec.condition`) plus localized rebound updrafts around `'waterfall'` notable features.

The deterministic thermal field couples cleanly with a pure MV2 glider / thermal-soaring controller (`10–25 m/s`, `~10:1` L/D ratio, exact rotating-frame Coriolis and anti-spin apparent-gravity unloading via `rotatingFrameAccel`) and a minimal, WCAG 2.2 AA lift-variometer HUD pill. Everything runs behind `?flags=ring-thermals` with **zero `@arcward/core` changes, zero edits to `packages/sim/src/player/**` or `packages/sim/src/craft/**`, zero `packages/ui/src/mount.ts` or `types.ts` edits, zero new `package.json` dependencies, and zero manual Cloudflare secrets**.

## Consumes

Every consumed package and symbol is verified against the workspace `package.json` manifests:

- `@arcward/core` (read-only, no contract edits; declared in `sim`, `ui`, `web`):
  - `RingPos`, `RingSpec`, `Ground`, `Water`, `Feature`, `FeatureKind`, `LightSample`, `INPUT_BUTTONS`, `TILE_BASE_M`, `FRAME_BUDGET_MS` (`sim: 2 ms`), `deltaPosS`, `floorMod`, `normalisePos`.
- `@arcward/light` (read-only; declared in `packages/sim/package.json` and `apps/web/package.json`):
  - `createLightSample`, `dayLengthS`, `duskDurationS`, `lightAtInto` (`packages/light/src/light.ts`).
- `@arcward/worldgen` (read-only; declared in `packages/sim/package.json` and `apps/web/package.json`):
  - `featuresNear` (`packages/worldgen/src/features/walking.ts` via `packages/worldgen/src/index.ts`), `RingContext` (`ringContext`).
- `@arcward/obs` (read-only; declared in `sim`, `ui`, `web`):
  - `obs.event`, `obs.count` for low-frequency lifecycle telemetry only (`thermals.glide.start`, `thermals.glide.end`, `thermals.source.enter`, `thermals.hud.toggle`); never emit per-tick events or coordinates (`32-telemetry-privacy.md`).
- `packages/sim` internals (read/call only; do not modify):
  - `System`, `World` (`packages/sim/src/core/types.ts`) — auto-discovered via `packages/sim/src/core/systems.ts`.
  - `wrapPos` (`packages/sim/src/core/pos.ts`), `copyPos` (`packages/sim/src/core/world.ts`), `discretePressCount` (`packages/sim/src/core/input.ts`).
  - `EYE_HEIGHT_M` (`1.65 m`), `STANDARD_GRAVITY_MPS2` (`9.80665 m/s^2`) (`packages/sim/src/player/capsule.ts`).
  - `getPlayerGround`, `getPlayerState`, `isFullRingSpec` (`packages/sim/src/player/system.ts`).
  - `activeWater`, `dryWaterState`, `getWaterState`, `isSurfaceWater`, `sharedRingContext`, `waterEnabled` (`packages/sim/src/water/state.ts`), `SWIM_DEPTH_M` (`packages/sim/src/water/controller.ts`).
  - `isCraftControllingView` (`packages/sim/src/craft/control.ts`).
  - `airDensityAt`, `craftAirThicknessM`, `ringGravityMps2`, `ringOmegaRadS`, `rotatingFrameAccel`, `safeGravityG` (`packages/sim/src/craft/physics.ts`).
  - `EARTH_SCALE_HEIGHT_M` (`8_500 m`), `MIN_AXIS_CLEARANCE_M` (`1_000 m`), `RIM_MARGIN_M` (`50 m`) (`packages/sim/src/craft/tuning.ts`).
  - `getArtificialRepairedMask` (`packages/sim/src/survey/artificial-state.ts`).
  - *Note on Layer 5 deps:* `@arcward/sim` does **not** depend on `@arcward/rng` or `@arcward/detmath`; rim-cascade anchor seeding uses a tiny self-contained deterministic FNV-1a + splitmix32 helper (matching `packages/sim/src/presence/demo-feed.ts`) and finite IEEE 754 float64 arithmetic with explicit non-finite input guards.
- `@arcward/ui` (read-only; `packages/ui/package.json` depends only on `@arcward/core`, `@arcward/address`, `@arcward/obs`, `@arcward/testkit` — **zero `@arcward/sim`, `@arcward/light`, or `@arcward/worldgen` imports inside `packages/ui`**):
  - `Panel`, `PanelContext`, `PanelInstance`, `discoverPanels` (`packages/ui/src/mount.ts`, `packages/ui/src/types.ts`).
  - `h`, `setAttr`, `setText` (`packages/ui/src/dom.ts`), adaptive scrim tokens (`packages/ui/src/scrim.ts`).
- `apps/web`:
  - `App` (`app.spec`, `app.readLiveView()`, `app.readCurrentView?.()`, `app.onRingChange`), `FeatureFlag` (`apps/web/src/skeleton/flags.ts`).

### Physical Formulas Verified Against `docs/design/01-physics-and-scale.md` (Rule 7)

All physics derive strictly from `RingSpec` numerical fields (zero branching on `ring.ringClass` per decision `2026-12-08-open-ring-classes`):

- **Surface gravity & spin:** $g = g_r \cdot g_0$ ($g_0 = 9.80665\text{ m/s}^2$), $v_{\text{spin}} = \sqrt{g \cdot r}$, $\omega = v_{\text{spin}} / r = \sqrt{g / r}$, $T = 2\pi r / v_{\text{spin}}$ (`bishop` $r = 1{,}000\text{ km}$: $v_{\text{spin}} = 3.13\text{ km/s}$, $T = 33.4\text{ min}$; `small` $r = 5{,}000\text{ km}$: $v_{\text{spin}} = 7.00\text{ km/s}$, $T = 74.8\text{ min}$; `great` $r = 153 \times 10^6\text{ km}$: $v_{\text{spin}} = 1{,}225\text{ km/s}$, $T = 9.08\text{ d}$).
- **Rotating-frame apparent gravity & Coriolis (`rotatingFrameAccel`):**
  - $r_{\text{eff}} = \max(1{,}000\text{ m},\; r - h)$, $v_\theta = \omega r_{\text{eff}} + v_s$ ($+s$ spinward).
  - $a_h = -v_\theta^2 / r_{\text{eff}}$, apparent weight $g_{\text{eff}} = -a_h / g_0 = (\omega r_{\text{eff}} + v_s)^2 / (r_{\text{eff}} \cdot g_0)$. At $v_s = -15\text{ m/s}$ anti-spinward on a `small` ring ($v_{\text{spin}} = 7{,}002.4\text{ m/s}$), a glider weighs $(1 - 15/7002.4)^2 = 0.9957\,g$ (`~0.43%` lighter, matching `21-player-movement-and-camera.md`); on a `bishop` ring ($v_{\text{spin}} = 3{,}131.6\text{ m/s}$) at $v_s = -25\text{ m/s}$, $(1 - 25/3131.6)^2 = 0.9841\,g$ (`~1.59%` lighter).
  - $a_s = 2\omega v_h + (v_s v_h) / r_{\text{eff}}$ (climbing $+v_h$ deflects spinward $+s$; descending $-v_h$ deflects anti-spinward $-s$); $a_u = 0$ (zero axial Coriolis).
- **Atmosphere scale height & lid (`airDensityAt`, `craftAirThicknessM`):**
  - $H = H_0 \cdot (g_0 / g) = 8{,}500 / \max(0.1, g_r)\text{ m}$, slab top $h_{\text{top}} = \min(30{,}000 / \max(0.1, g_r),\; \max(100,\; 0.95 \cdot h_{\text{rim}}))$, $\rho(h) = \rho_0 e^{-\max(0, h) / H}$ with cubic Hermite taper to exact `0` across $[0.85\,h_{\text{top}},\, h_{\text{top}}]$.
- **Terminator ground sweep (`packages/light/src/squares.ts`):**
  - Scheme A (`squares`): local day $T_{\text{day}} = \text{periodS} / \text{count}$, terminator ground speed $v_{\text{term}} = C / \text{periodS}$ along $+s$, penumbra duration $\Delta t_{\text{pen}} = \text{duskDurationS}(\text{spec})$, ground penumbra width $W_{\text{pen}} = v_{\text{term}} \cdot \Delta t_{\text{pen}}$.
  - Scheme B (`orbital`): $v_{\text{term}} = C / \text{dayLengthS}$, same `lightAtInto` temporal gradient probe.
  - Scheme C (`artificial`): scaled by `clamp(artificial.condition, 0, 1)` and respects `repairedMask`.

## Produces

Clean 2-PR split so pure deterministic sim physics and the accessible HUD variometer land independently:

### PR 1/2 — Deterministic ring thermal field, MV2 glider soaring, and `thermals` sim system (`packages/sim`)

Additive exports from `packages/sim/src/index.ts` backed by `packages/sim/src/thermals/**`:

- **Types & provisional tuning (`packages/sim/src/thermals/types.ts`, `tuning.ts`):**
  - `RING_THERMALS_FLAG = 'ring-thermals'`.
  - `ThermalSourceKind = 'none' | 'terminator' | 'spire' | 'cascade' | 'waterfall'`.
  - `TerminatorPhase = 'none' | 'dawn' | 'dusk'`.
  - `ThermalColumn`: `{ id: string; kind: 'spire' | 'cascade' | 'waterfall'; pos: RingPos; radiusM: number; heightM: number; peakLiftMps: number; conditionScale: number }`.
  - `ThermalSample` (pre-allocated mutable scratch struct; zero per-tick allocations):
    `{ liftMps: number; surgeS: number; surgeU: number; terminatorLiftMps: number; spireLiftMps: number; cascadeLiftMps: number; dominantSource: ThermalSourceKind; intensity: number; terminatorPhase: TerminatorPhase; airDensity: number; effectiveG: number }`.
  - `GliderState`: `{ active: boolean; pos: RingPos; velS: number; velU: number; velH: number; airspeedMps: number; altAglM: number; rollRad: number; liftMps: number; dominantSource: ThermalSourceKind; effectiveG: number; discontinuity: boolean }`.
  - `GliderControls`: `{ forward: number; strafe: number; flare: boolean; dive: boolean; yaw: number; pitch: number; reducedMotion?: boolean }`.
  - `DEFAULT_THERMAL_TUNING` (provisional):
    - Terminator: `terminatorMaxDawnLiftMps = 10.0`, `terminatorMaxDuskSinkMps = -2.5`, `terminatorMaxSurgeMps = 18.0`, `terminatorCeilingScaleH = 0.45` (clamped `[2_500, 6_000] m`).
    - Spires: `spireQueryRadiusM = 1_500`, `spireRefreshDistM = 250`, `spireMinScore = 0.50`, `spireMinRadiusM = 60`, `spireMaxRadiusM = 180`, `spireMinHeightM = 1_200`, `spireMaxHeightM = 3_500`, `spireMinLiftMps = 6.0`, `spireMaxLiftMps = 16.0`, `spireEmAssistFloor = 0.20` (active only inside `h < craftAirThicknessM` on non-vacuum rings or scaled by `condition`).
    - Rim cascades & waterfalls: `rimCascadeBandM = 4_000` (clamped to `<= 0.15 * widthM` on narrow test rings), `rimCascadeSpacingM = 3_000`, `rimCascadeRadiusM = 450`, `rimCascadeMaxHeightM = 3_500`, `rimCascadePeakLiftMps = 11.0`, `rimCascadeMinOceanFraction = 0.02`, `waterfallRadiusScale = 1.4` (`[45, 140] m`), `waterfallPeakLiftMps = 7.0`.
    - Total lift clamp: `[-6.0, +20.0] m/s`.
    - MV2 glider: `gliderMinSpeedMps = 10`, `gliderCruiseSpeedMps = 18`, `gliderMaxSpeedMps = 25`, `gliderNominalLD = 10` (still-air sink `~1.8 m/s` at cruise), `gliderMinDeployAglM = 3.0`, `gliderMaxComfortRollRad = 0.20` (`0.25×` when `reducedMotion`).
- **Pure deterministic field engine (`packages/sim/src/thermals/field.ts`):**
  - `createThermalSample(): ThermalSample`.
  - `conditionStrengthFactor(condition: RingSpec['condition']): number` (`pristine: 1.0`, `weathered: 0.85`, `failing: 0.55`, `wrecked: 0.25`).
  - `evaluateTerminatorThermal(spec, absS, u, heightM, aglM, timeS, repairedMask, out)`:
    - Samples `@arcward/light`'s `lightAtInto(spec, absS, u, timeS, scratch0, repairedMask)` and `timeS ± dtProbe` (`dtProbe = clamp(duskDurationS(spec) * 0.05, 1, 60)`, fallback `5 s`).
    - Evaluates penumbra factor `4 * sunVisible * (1 - sunVisible)` and temporal sign `dsunDt` (`> 0` dawn updraft + capped `+s` tailwind surge; `< 0` dusk cooling sink).
    - Scales cleanly by `airDensityAt(spec, heightM)` (exact `0` on vacuum rings or at/above `craftAirThicknessM(spec)`).
  - `collectThermalColumns(spec, ctx, pos, queryRadiusM, out)`:
    - Queries `featuresNear(ctx, pos, queryRadiusM)` (when `ctx` is present) for eligible `'peak'`/`'ridge'` Builder Spire columns and `'waterfall'` mist columns.
    - Generates deterministic periodic rim-cascade plume columns along `s` when `spec.widthM * 0.5 - Math.abs(pos.u) <= rimBandM` and `spec.oceanFraction >= rimCascadeMinOceanFraction` using self-contained FNV-1a + splitmix32 seeded from `spec.seed` (zero `@arcward/rng` dependency; exact `s = 0` seam wrapping via `floorMod`).
  - `evaluateThermalField(spec, pos, aglM, timeS, columns, repairedMask, out)`:
    - Combines terminator, spire, rim-cascade, and waterfall contributions using float64 `deltaPosS` across `s = 0`, writes `dominantSource`, normalized `intensity` (`[0, 1]`), `airDensity`, and stationary `effectiveG` without allocating.
- **Pure MV2 glider & thermal-soaring step (`packages/sim/src/thermals/glide.ts`):**
  - `createGliderState(pos, circumferenceM): GliderState`.
  - `stepThermalGlide(state, ring, ground, water, thermal, controls, dtS, tuning?)`:
    - Mutates `state` in place (zero per-tick allocations).
    - Integrates glider aerodynamics (`10–25 m/s` airspeed, `~10:1` L/D sink rate in still air, smooth climb when `thermal.liftMps > sinkRateMps`, terminator tailwind surge when surfing dawn penumbra, exact `rotatingFrameAccel` Coriolis & apparent-gravity unloading, comfort-clamped banking `rollRad`, rim-wall `RIM_MARGIN_M` clamp, and `MIN_AXIS_CLEARANCE_M` axis guard).
    - Grounds cleanly (`active = false`) on terrain/water touchdown without bounce or `NaN`.
- **Auto-discovered sim system & runtime API (`packages/sim/src/thermals/state.ts`, `system.ts`):**
  - `system: System` (`name: 'thermals'`, `order: 125` — strictly after `player` `110` and `craft` `120`, before `survey` `200`).
  - Fast-path guard: returns immediately (`0.000 ms`, zero allocations) when `!world.flags.has(RING_THERMALS_FLAG) || !world.ring`.
  - Holds per-world `ThermalRuntime` in a `WeakMap<World, ThermalRuntime>` (caches `ThermalColumn[]`, refreshing only when horizontal move `> 250 m` or `world.ring` changes).
  - Evaluates `evaluateThermalField(...)` each tick into `rt.sample` (readable via `getThermalState(world)`).
  - **Zero-conflict MV2 glider ownership:**
    - Yields completely to `world.view.mode === 'fly'`, active `world.path`, and `isCraftControllingView(world)` (so `?flags=craft,ring-thermals` never collide on `view.pos` while keeping `getThermalState(world)` live for the variometer!).
    - When on foot (`walk` mode, `!isCraftControllingView(world)`), tracks `wasAirborne` (same double-jump arming discipline as `craft/system.ts`) and deploys gliding on airborne jump press when `altAglM >= 3.0 m` and `airDensity > 0`; tracks `rt.lastEyePos` vs `view.prev` (with `player/system.ts` ground-clamp tolerance) so `player/system.ts` never wipes airborne velocity, and hands back cleanly on touchdown or deep-water plunge (`SWIM_DEPTH_M`).
  - Public helpers re-exported from `packages/sim/src/index.ts`:
    - `RING_THERMALS_FLAG`, `DEFAULT_THERMAL_TUNING`, `createThermalSample`, `conditionStrengthFactor`, `evaluateTerminatorThermal`, `collectThermalColumns`, `evaluateThermalField`, `createGliderState`, `stepThermalGlide`, `getThermalState(world)`, `getGliderState(world)`, `setThermalsGround(world, ground)`, `setThermalsReducedMotion(world, reducedMotion)`, and all TypeScript types.

### PR 2/2 — Minimal HUD lift-variometer pill and `?flags=ring-thermals` web wiring (`packages/ui`, `apps/web`)

- **Dormant lift-variometer pill (`packages/ui/src/panels/thermals/**`, additive export in `packages/ui/src/index.ts`):**
  - Exports `RING_THERMALS_EVENT = 'arcward:ring-thermals'`, `RING_THERMALS_READY_EVENT = 'arcward:ring-thermals-ready'`, and `RingThermalsHudDetail` from `packages/ui/src/index.ts` (zero edits to `packages/ui/src/mount.ts` or `types.ts`, zero `@arcward/sim`/`@arcward/light`/`@arcward/worldgen` imports inside `packages/ui`).
  - Auto-discovered via `discoverPanels()` (`id: 'thermals'`, `area: 'bottom-left'`, `order: 25`), staying completely `hidden` (`0.000 ms`, zero DOM mutations) unless `?flags=ring-thermals` dispatches `RING_THERMALS_EVENT`; dispatches `RING_THERMALS_READY_EVENT` on mount so `boot.ts` replays the active snapshot even when `mountUi` resolves asynchronously.
  - Compact pill UI:
    - Bipolar lift-rate variometer bar + tabular numeric readout (`+8.4 m/s ↑`, `-1.2 m/s ↓`, `0.0 m/s ·`) using directional glyphs + polarity text (never relying on color alone).
    - Active thermal source badge (`Terminator Dawn`, `Terminator Dusk`, `Spire Uplift`, `Rim Cascade`, `Waterfall Mist`, or `Calm Air`).
    - Compact glider / apparent-`g` sub-line when aloft (`Gliding · 18 m/s · 0.99 g`), plus `aria-live="polite"` announcement throttled on source transitions only (never spamming every tick).
    - Uses adaptive scrim tokens (`scrim.ts`) guaranteeing `>= 4.5:1` WCAG 2.2 AA contrast, hides automatically in `.aw-clean`, and disables bar transitions under `prefers-reduced-motion: reduce`.
- **Main-thread deterministic bridge & lazy flag (`apps/web/src/thermals/**`, `apps/web/src/flags/ring-thermals*`):**
  - `apps/web/src/thermals/boot.ts`: samples `evaluateThermalField` at `10 Hz` (`100 ms`) from `app.spec`, `app.readLiveView()` (high-rate pose), and `app.readCurrentView?.()` (`AppViewSnapshot` providing `timeS` & `mode`), caching `ringContext(app.spec)` from `@arcward/worldgen` + `collectThermalColumns(...)` per ring, deriving vertical climb rate `dh/dt` cleanly from consecutive poses (zero `@arcward/core` `SimToMain` changes), and dispatching `RING_THERMALS_EVENT` to the variometer panel (replaying immediately on `RING_THERMALS_READY_EVENT` to avoid async `mountUi` startup races).
  - `apps/web/src/flags/ring-thermals.ts` (+ `.test.ts` + `.browser.test.ts`):
    - Dynamically imports `apps/web/src/thermals/boot.ts` only when `?flags=ring-thermals` is active (`0` bytes / `0 ms` on default pages).
    - Wires collision-free **`KeyL`** hotkey (verified unused across `packages/input`, `packages/ui`, and `apps/web`) to toggle the variometer pill visibility while keeping thermal physics active, strictly guarded against `dialog[open]`, editable targets (`INPUT`/`TEXTAREA`/`SELECT`/`isContentEditable`), modifiers (`ctrlKey`/`metaKey`/`altKey`/`shiftKey`), `repeat`, and `.aw-clean`.

## Steps

1. **PR 1/2 — Unit tests first (`packages/sim/src/thermals/thermals.test.ts`):**
   - Test `evaluateTerminatorThermal` across all three light schemes (`squares`, `orbital`, `artificial`), verifying:
     - Strong positive updraft (`> 0`) at dawn penumbra (`sunVisible ≈ 0.5`, `dsunDt > 0`), negative sink at dusk (`dsunDt < 0`), and `0` at steady noon/midnight.
     - Exact `0` lift on vacuum rings (`atmosphere.density = 0`) and at/above `craftAirThicknessM(spec)`.
     - Zero `NaN` across `s = 0` wrap, negative/huge `timeS`, and non-finite inputs.
   - Test `collectThermalColumns` and `evaluateThermalField`:
     - Prominent `'peak'`/`'ridge'` features create Builder Spire uplift columns up to `1.2–3.5 km`; `'waterfall'` features create localized mist updrafts; rim-wall belt (`|u| -> widthM / 2`) generates deterministic periodic rim-cascade plumes gated by `oceanFraction` and attenuated by `spec.condition`.
     - Exact seam wrap across `s = 0` via `deltaPosS` at great-ring scale (`R = 1.53e11 m`).
     - Zero `ringClass` string checks (synthetic custom ring specs work purely from numerical `RingSpec` fields).
   - Test `stepThermalGlide`:
     - Still air maintains `~10:1` glide ratio (`10–25 m/s`); entering a `+8 m/s` dawn terminator or spire thermal climbs smoothly (`velH > 0`, gaining altitude).
     - Anti-spinward gliding on a `bishop` / `small` ring lowers `effectiveG` in exact agreement with `rotatingFrameAccel`; climbing induces spinward `+s` Coriolis deflection; `reducedMotion` scales `rollRad` by `0.25`.
     - Ground/water touchdown disengages gliding cleanly without bounce or `NaN`.
   - Test `thermals` auto-discovered system (`order: 125`):
     - Completely inert (`0` allocations, bit-identical `view.pos`, `getThermalState(world) === null`) when `?flags=ring-thermals` is absent.
     - Yields cleanly to `'fly'` mode, `world.path`, and `isCraftControllingView(world)`.
     - Airborne double-jump deploys glider smoothly without velocity wipe from `player/system.ts` and hands back cleanly on touchdown.
   - Budget test: measure `evaluateThermalField` + `stepThermalGlide` over `5,000` ticks (real budget `< 0.05 ms` median per tick; Vitest guard fails only at `10× = 0.5 ms` per `AGENTS.md` Rule 9, printing measured microseconds).
2. **PR 1/2 — Implement `packages/sim/src/thermals/**` and additive `packages/sim/src/index.ts`:**
   - Implement `types.ts`, `tuning.ts`, `field.ts`, `glide.ts`, `state.ts`, `system.ts`, and additive exports in `packages/sim/src/index.ts`.
   - Run `node tools/check/src/cli.ts`, `pnpm --filter @arcward/sim typecheck`, `lint`, and `test`.
3. **PR 2/2 — Implement dormant variometer HUD pill and `?flags=ring-thermals` flag (`packages/ui`, `apps/web`):**
   - Write unit & browser tests (`packages/ui/src/panels/thermals/thermals.test.ts`, `thermals.browser.test.ts`, `apps/web/src/flags/ring-thermals.test.ts`, `ring-thermals.browser.test.ts`) verifying:
     - Dormant (`hidden`, zero DOM work) when flag is off.
     - Bipolar lift readout + directional arrows + source chip update within `< 0.15 ms` (`CLS = 0`).
     - WCAG 2.2 AA contrast (`>= 4.5:1`) with adaptive scrim tokens, `prefers-reduced-motion` transition suppression, and `.aw-clean` auto-hide.
     - `KeyL` toggle respects `dialog[open]`, editable inputs, modifiers, `repeat`, and `.aw-clean`.
   - Implement `packages/ui/src/panels/thermals/**`, additive `packages/ui/src/index.ts`, `apps/web/src/thermals/**`, and `apps/web/src/flags/ring-thermals.ts`.
   - Run `node tools/check/src/cli.ts`, `pnpm --filter @arcward/ui check`, `pnpm --filter @arcward/web check`, and verify on Cloudflare preview URL with `?flags=ring-thermals` (and `?flags=craft,ring-thermals`).

## Definition of done

- Both PR 1/2 (`packages/sim/src/thermals/**`) and PR 2/2 (`packages/ui/src/panels/thermals/**`, `apps/web/src/thermals/**`, `apps/web/src/flags/ring-thermals*`) pass `node tools/check/src/cli.ts`, `pnpm check`, and all Node + Chromium Vitest tests with zero `NaN` / non-finite outputs.
- **Physics & determinism verified (Rule 7):**
  - All formulas (`v_spin`, `omega`, `effectiveG`, Coriolis `aS`, `airDensityAt`, `craftAirThicknessM`, `lightAtInto` penumbra gradient) match `docs/design/01-physics-and-scale.md` and `packages/sim/src/craft/physics.ts` with zero `ringClass` string branching and zero `Date.now()` / `Math.random()`.
  - Vacuum rings (`atmosphere.density = 0`) and altitudes `>= craftAirThicknessM(spec)` produce exact `0` atmospheric thermal lift.
- **Performance budgets (recorded in session log):**
  - `thermals` sim tick when flag is off: `0.000 ms`, zero allocations.
  - `thermals` sim tick when active (steady state with cached columns): `< 0.05 ms` median per tick (Vitest guard `10× = 0.5 ms` per `AGENTS.md` Rule 9).
  - Variometer HUD pill DOM update at `10 Hz`: `< 0.15 ms`, zero layout shift (`CLS = 0`).
  - Default page without `?flags=ring-thermals` pays `0` bundle bytes and `0 ms` CPU (lazy dynamic import).
- **Accessibility (`docs/design/30-accessibility.md`):**
  - Variometer pill meets WCAG 2.2 AA (`>= 4.5:1`) using `scrim.ts`, communicates lift/sink via arrow glyph + signed number + source label (never color alone), honors `prefers-reduced-motion`, hides in `.aw-clean`, and guards `KeyL` cleanly.
- **Strict isolation:** Zero edits to `packages/core`, `pnpm-lock.yaml`, `packages/sim/src/player/**`, `packages/sim/src/craft/**`, `packages/ui/src/mount.ts`, or `packages/ui/src/types.ts` (only an additive `'thermals'` panel-discovery entry in `packages/ui/src/mount.browser.test.ts`); zero manual Cloudflare secrets; verified live behind `?flags=ring-thermals` on preview URL (`Refs #173`).

## Out of scope

- **Volumetric visual thermal wisps, cloud-street ribbons, and wing-edge first-person glider mesh (`packages/render`):** Separate follow-up render task once thermal field physics lands; v1 is pure sim physics + minimal variometer HUD pill.
- **Audio variometer tone & wind-rush synthesis (`packages/audio`):** Separate follow-up extending `audio-soundscape` (`25-audio.md`) from `ThermalSample.liftMps`.
- **Anti-spin vacuum rim-wall sky-tracks / funiculars, inertial-chord sub-orbital drop-hoppers, and river hydro-skimmers (`#173` items 2, 3, 5, 6):** Separate M2/M4 tasks (`sim-flycycle-and-boost` already models high-altitude drag-free ballistic chords on the personal ship; rim transit and river skimmers follow in dedicated tasks).
- **Direct coupling of thermal forces into mounted `flycycle` / `ship` physics (`packages/sim/src/craft/step.ts`):** Deferred to a tiny additive follow-up once PR 1/2 merges so `packages/sim/src/craft/**` stays 100% disjoint during concurrent craft fixes.
- **Closing `#173`:** This task implements the thermal soaring & uplift slice (`Refs #173`); `#173` stays open for the remaining ringworld travel catalog items (rim sky-tracks, river hydro-skimmers, ballistic drop-hoppers).
