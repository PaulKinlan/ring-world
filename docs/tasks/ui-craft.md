---
id: ui-craft
title: "Craft tier selector, rotating-frame HUD instruments, and ?flags=craft web wiring (#331)"
milestone: M2
wave: 12
package: packages/ui
owns:
  - packages/ui/src/panels/craft/**
  - packages/ui/src/types.ts                        # additive optional craft state & callbacks
  - packages/ui/src/mount.ts                        # optional G hotkey gated strictly when craft is enabled
  - apps/web/src/craft/**                           # lazy craft bridge & controller
  - apps/web/src/flags/craft.ts                     # ?flags=craft feature flag entry
  - apps/web/src/flags/ui-onboarding-and-privacy.ts # additive craftUiApi spread + sim 'craft' listener
depends_on: [contract-craft, sim-craft-bridge, ui-overlay, ui-polish]
critical_path: false
size: M
design: [01-physics-and-scale.md, 05-architecture.md, 13-fast-travel.md, 20-core-loop.md, 21-player-movement-and-camera.md, 30-accessibility.md]
---

## Goal

Surface the planned M2 craft tiers (`Foot`, `Suit`, `Flycycle`, `Ship`) behind
`?flags=craft` (`#331`, accepted decision `2026-12-08-flying-craft-in-m2`): add a compact,
accessible craft panel in `@arcward/ui` (`packages/ui/src/panels/craft/`) showing tier
selection, boost capacitor gauge, altitude AGL & water-skim indicator, spinward/anti-spin
velocity, apparent gravity (`effectiveG`, highlighting orbital unloading toward `0.00 g`),
air density (`atm` / `Vacuum`), and comfort-roll attenuation (`reducedMotion`), wired
lazily through `apps/web/src/flags/craft.ts` so default pages without `?flags=craft` remain
visually, structurally, and bundle-size untouched.

## Consumes

- `CRAFT_FLAG`, `CRAFT_TIERS`, `CraftTier`, `CraftTelemetry`, `MainToSim`
  (`setCraftTier`, `setCraftOptions`), and `SimToMain` (`craft`) from `@arcward/core`
  (`contract-craft`).
- Existing overlay architecture (`Panel`, `UiState`, `UiApi`, `mountUi`, `UI_UPDATE_MS`,
  design tokens `--aw-bg`, `--aw-text`, `--aw-dim`, `--aw-accent`, `--aw-line`, `.aw-ui.aw-clean`,
  `a11y.browser.test.ts`) from `ui-overlay` and `ui-polish` (`packages/ui/src/`).
- Existing lazy flag-registration pattern (`apps/web/src/instant-class-switch/bridge.ts`,
  `apps/web/src/flags/instant-class-switch.ts`, and `apps/web/src/flags/ui-onboarding-and-privacy.ts`).
- `sim-craft-bridge` worker handling behind `?flags=craft` (`packages/sim/src/worker.ts`).

## Produces

- **`packages/ui/src/types.ts`** (strictly additive optional fields):
  - Re-exports `CraftTier` and `type UiCraftState = CraftTelemetry` (or mirrors `@arcward/core`'s `CraftTelemetry`).
  - `UiState.craft?: UiCraftState | null` (undefined/null when `?flags=craft` is inactive).
  - `UiApi.setCraftTier?(tier: CraftTier): void`
  - `UiApi.setCraftReducedMotion?(reducedMotion: boolean): void`
- **`packages/ui/src/panels/craft/`** (`panel.ts`, `format.ts`, `format.test.ts`, `panel.browser.test.ts`):
  - Registered automatically via `discoverPanels()` (`area: 'bottom-right'`, `order: 0`).
  - Hidden cleanly (`el.hidden = true`) whenever `!api.setCraftTier` (leaving non-flag HUD
    pixels bit-identical) and under clean screenshot mode (`.aw-ui.aw-clean`); flight-only
    telemetry instruments collapse while on `Foot` (`tier === 'none'`).
  - Pure formatting helpers in `format.ts` (zero DOM, finite-guarded):
    - Speed formatting (`m/s` / `km/s` + spinward `+s` / anti-spin `-s` indicator).
    - Altitude AGL formatting (`m` / `km` + `Water` tag when `overWater === true`, else `AGL`).
    - Apparent gravity formatting (`0.74 g`, highlighting `0.00 g · Orbital float` when `|effectiveG| < 0.05` and mounted).
    - Air density formatting (`1.00 atm` -> `Thin air` -> `Vacuum · Ballistic` when `airDensity <= 0.001`).
    - Capacitor charge formatting (`0–100%` integer pct + status `'Boosting' | 'Ready' | 'Recharging' | 'Low'`).
    - Next-tier cycler `nextCraftTier(current)` (`none -> suit -> flycycle -> ship -> none`).
  - Accessible HTML controls & telemetry:
    - Segmented tier selector (`Foot`, `Suit`, `Flycycle`, `Ship`) with `role="group"`,
      `aria-pressed`, and `button.blur()` on activation so `Space` climbs/hops instead of
      re-activating a focused button.
    - Controls hint line specific to active tier (e.g. Suit: `Double-tap Space in mid-air`;
      Flycycle: `WASD drive · Space/C trim & hop · Shift boost`; Ship: `Shift pulse · Space/C climb · Air fades to ballistic vacuum`).
    - `role="progressbar"` boost capacitor meter with text `%` + non-color status label
      (honoring `prefers-reduced-motion`).
    - `Calm roll` (`aria-pressed`) toggle wired to `api.setCraftReducedMotion?.(!reducedMotion)`
      with live comfort-roll angle readout.
- **`packages/ui/src/mount.ts`**:
  - Optional non-conflicting `KeyG` (`G`) shortcut cycling craft tier ONLY when
    `api.setCraftTier` is defined, ignoring typing targets, modifiers (`ctrlKey`, `metaKey`,
    `altKey`), open `<dialog open>`, and `.aw-ui.aw-clean` (never touches `1`–`9`, `WASD`,
    `F`, `E`, `C`, `H`, `M`, `R`, `T`, `K`, `Tab`, `Esc`, `[`, `]`).
- **`apps/web/src/flags/craft.ts`** + **`apps/web/src/craft/`** + **`apps/web/src/flags/ui-onboarding-and-privacy.ts`**:
  - Tiny zero-dependency WeakMap bridge (`craftUiApi(app)` + `registerCraftBridge(app, ...)`).
  - Lazy-loads controller when `?flags=craft` is active (zero initial boot bundle impact when off):
    hydrates initial `reducedMotion` from `matchMedia('(prefers-reduced-motion: reduce)')`,
    forwards `setCraftTier` (automatically exiting debug `'fly'` back to `'walk'` when equipping
    `'suit'`, `'flycycle'`, or `'ship'`), forwards `setCraftReducedMotion`, subscribes to
    `app.sim.on('craft', ...)` and updates `ui.update({ craft })` within `UI_UPDATE_MS`.

## Steps

1. **PR 1/2 (`packages/ui`):**
   - Write pure unit tests first in `packages/ui/src/panels/craft/format.test.ts` (NaN/Infinity
     guards, spinward/anti-spin formatting, orbital float threshold, air-to-vacuum wording,
     tier cycling) and browser + WCAG 2.2 AA tests in `packages/ui/src/panels/craft/panel.browser.test.ts`
     (hidden when `api.setCraftTier` omitted, button switching + `blur()` on click, `KeyG`
     hotkey + typing/dialog/modifier guards, `Calm roll` toggle, 200% zoom no overflow,
     axe-core `0` violations, `< 0.2 ms` panel render budget).
   - Add optional `UiCraftState` / `setCraftTier` / `setCraftReducedMotion` to `types.ts`,
     build `packages/ui/src/panels/craft/{format.ts,panel.ts}`, and wire guarded `KeyG`
     into `mount.ts`.
   - Verify `pnpm --filter @arcward/ui test`, `typecheck`, `lint`, and `a11y.browser.test.ts`.
2. **PR 2/2 (`apps/web`):**
   - Write unit & browser tests in `apps/web/src/craft/` verifying `?flags=craft` registration
     send/receive (`setCraftTier`, `setCraftOptions`, `craft` telemetry -> `ui.update`), clean
     teardown, debug `fly` exit when mounting a craft, and zero overhead/DOM when flag is absent.
   - Add `apps/web/src/craft/` and `apps/web/src/flags/craft.ts`, and spread `...craftUiApi(app)`
     + `sim.on('craft', ...)` into `apps/web/src/flags/ui-onboarding-and-privacy.ts`.
   - Run `pnpm --filter @arcward/web test`, `typecheck`, `lint`, `build`, `pnpm check`, and
     verify interactively on the Cloudflare Preview URL behind `?flags=craft` (recording `ui.update`
     CPU budget and screenshots across `Foot`, `Suit`, `Flycycle`, `Ship` in `docs/log/YYYY-MM-DD-ui-craft.md`).

## Definition of done

- Default pages without `?flags=craft` show zero UI, DOM, keybinding, or initial-bundle changes.
- With `?flags=craft`, players can select `Foot`, `Suit`, `Flycycle`, or `Ship` via click or
  `G`, fly seamlessly with `WASD` + `Space`/`C` + `Shift` boost, watch real-time speed, AGL /
  water-skim, boost charge, `effectiveG` orbital unloading, and `airDensity` vacuum transition,
  and toggle `Calm roll` (`reducedMotion`).
- `packages/ui` WCAG 2.2 AA (`>= 4.5:1` contrast, keyboard focus, axe-core `0` violations,
  200% zoom, `prefers-reduced-motion`) and panel budget (`ui.update < 1 ms`, `< 0.2 ms/panel`)
  pass and are recorded in the log.
- Verified end-to-end on the deployed Cloudflare preview URL behind `?flags=craft` with zero
  console/page/WebGPU errors.

## Out of scope

- First-person vehicle geometry, flycycle handlebars / ship canopy silhouette, thruster wake,
  and horizon roll camera rendering (`render-craft`).
- Procedural craft audio (hover hum, thruster whine, boost roar, vacuum transmission).
- Modifying provisional physics constants in `packages/sim/src/craft/tuning.ts` (awaiting
  Paul's tuning feedback on `#331`), third-person camera (`2026-12-08-first-person-camera`),
  hardcoding ring class names (`2026-12-08-open-ring-classes`), or closing `#331`.
