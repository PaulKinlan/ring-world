---
id: instant-class-switch
title: "Hot-swap ring classes in place (1-5 or Keep view) preserving look and elevation (#179)"
milestone: M1.5
wave: 11
package: apps/web
owns:
  - apps/web/src/instant-class-switch/**
  - apps/web/src/app.ts
  - packages/ui/src/types.ts
  - packages/ui/src/mount.ts
  - packages/ui/src/panels/ring-picker/**
depends_on: [app-shell, m1-integration, render-core, sim-core, ui-onboarding-and-privacy]
critical_path: false
size: M
design: [05-architecture.md, 06-open-decisions.md, 07-world-addresses.md, 14-threads-and-workers.md, 21-player-movement-and-camera.md]
---

## Goal

Split out from `ui-theodolite-and-controls` after `#211` shipped separately in `PR #603` so `#179` lands cleanly without blocking on `#166`. Today selecting another preset in `ring-picker` calls `navigate(...)` and reloads the page (`location.assign`), dropping your upward camera angle, height above ground, and place in the day cycle. Add live in-place ring-class switching via `1`–`9` (covering presets `1`–`5`: `great`, `orbital`, `tuned`, `small`, `bishop` in `TOUR_PRESET_ORDER`) and a **"Keep view"** toggle in `ring-picker` that swaps `RingSpec` across `render`, `sim`, and `worldgen` workers while preserving `(h - groundH, yaw, pitch, dayFraction)` and keeping `?class=` synced in the address bar without a reload.

## Consumes

- `MainToRender` (`{ v: 1, type: 'setRing', spec }`), `MainToSim` (`{ v: 1, type: 'setRing', spec, spawn, look, altM? }` and `{ v: 1, type: 'setTime', timeS }`), `SimToMain` (`'view'` giving `{ pos, look, timeS, mode }`), and `GenBroadcast` (`'setRing'`) from `@arcward/core` (`packages/core/src/messages.ts`) — zero `packages/core` changes required.
- `Renderer.setRing(ring)` (`packages/render/src/frame/renderer.ts`), `packages/render/src/worker.ts` (`'setRing'` forwarding `onRing(s)` to `apps/web/src/integration/worldgen-link.ts`), and `packages/sim/src/worker.ts` (`'setRing'` calling `setRing` + `placePlayer(run.world, defaultGroundForRing(m.spec), ...)`).
- `buildRing`, `addressFromView`, `timeForT`, `tAt`, `CLASS_ATMOSPHERE_FLAG` from `apps/web/src/world.ts`; `buildNavigationUrl` from `apps/web/src/flags/ui-onboarding-and-privacy.ts`; `App` (`app.render`, `app.sim`, `app.spec`, `app.address`, `app.hub`) from `apps/web/src/app.ts`; `shader-debug` keybinding behavior from `apps/web/src/integration/shader-debug-overlay.ts`.
- `TOUR_PRESET_ORDER` and `orderedTourPresets` (`packages/ui/src/panels/ring-picker/tour.ts`), `ring-picker` (`packages/ui/src/panels/ring-picker/panel.ts`), `mountUi` (`packages/ui/src/mount.ts`), and `UiApi` (`packages/ui/src/types.ts`).
- `defaultGroundForRing` from `@arcward/worldgen` (imported lazily on first class swap so initial boot bundle size stays unchanged).

## Produces

- **In `@arcward/ui` (`packages/ui/`, PR 1/2):**
  - Additive optional callback `UiApi.switchPreset?: (ringClass: RingClass, opts: { preserveView: boolean }) => void` in `packages/ui/src/types.ts` (when absent, `ring-picker` falls back cleanly to `api.navigate`).
  - A **"Keep view"** toggle in `packages/ui/src/panels/ring-picker/panel.ts` (`preserveView` defaulted to `true` when `switchPreset` is provided) controlling whether preset dropdown changes hot-swap in place or perform a full navigation.
  - Dynamic digit hotkeys (`1`–`9`) in `packages/ui/src/mount.ts` bound to `orderedTourPresets(api.presets)[index]` (never hardcoding class IDs per decision `2026-12-08-open-ring-classes`), calling `switchPreset(preset.id, { preserveView: true })`. Ignores keypresses when modifiers (`ctrlKey`, `metaKey`, `altKey`) are pressed, focus is inside an editable element (`INPUT`, `TEXTAREA`, `SELECT`, `isContentEditable`), an open modal `<dialog open>` or `.aw-ui.aw-clean` screenshot mode is active, or `?flags=shader-debug` is active (where `1`–`4` control split/depth/normals/distance inspection).
- **In `@arcward/web` (`apps/web/`, PR 2/2):**
  - Pure swap transform helpers in `apps/web/src/instant-class-switch/` computing:
    - Target `RingSpec` via `buildRing(currentRingName, { ...currentOverrides, ringClass }, { classAtmosphere })` (`ringClass` updated without resetting `ring` seed name or unrelated overrides).
    - Target `spawn` along/across coordinates with `u` clamped inside `[-newSpec.widthM * 0.48, +newSpec.widthM * 0.48]` and `s` preserved via fractional ring arc `floorMod(absS(pos), oldSpec.circumferenceM) / oldSpec.circumferenceM * newSpec.circumferenceM` (normalized via `fromAbsS`).
    - Target `altM` for `mode === 'fly'` as `newGroundH + Math.max(0, pos.h - oldGroundH)` (using lazily imported `defaultGroundForRing`), and omitting `altM` for `mode === 'walk'` so `sim` snaps cleanly to walkable terrain while keeping exact `[yaw, pitch]`.
    - Target `timeS = timeForT(newSpec, newSpawn, tAt(oldSpec, pos, lastTimeS))` so solar/eclipse phase (`dayFraction`) stays constant across different ring day lengths.
  - Additive live-ring update method on `App` (`apps/web/src/app.ts`) updating `app.spec`, `app.address`, `sim.on('view')` active `spec` reference, `hub.setContext`, and `history.replaceState` (`?class=<ringClass>` without reload, preserving active `?flags=`, `?q=`, `?telemetry=`, `?tour=`), broadcasting `setRing` to `render` + `sim` (`+ setTime`) and emitting `obs.event('ring.hot_swap', { from, to, keepView, mode })`.
  - Feature flag `apps/web/src/flags/instant-class-switch.ts` (`?flags=instant-class-switch`) wiring `switchPreset` and syncing `ui.update({ ring, address, dayFraction })` on swap.

## Steps

1. **PR 1/2 (`packages/ui`):** Tests first in `packages/ui/src/panels/ring-picker/panel.browser.test.ts` and `packages/ui/src/mount.browser.test.ts` covering the `"Keep view"` toggle, dynamic `1`–`5` preset selection via `orderedTourPresets`, input/dialog/`shader-debug`/modifier guards, and `a11y.browser.test.ts` WCAG 2.2 AA compliance (`< 1 ms/frame`, `< 0.2 ms/panel`). Implement `UiApi.switchPreset`, `"Keep view"`, and `mount.ts` hotkeys.
2. **PR 2/2 (`apps/web`):** Pure Node tests first in `apps/web/src/instant-class-switch/` verifying `u` clamping across `great`/`orbital`/`tuned`/`small`/`bishop`, `(h - groundH)` preservation in `fly` mode, `walk` ground snapping (`altM: undefined`), `[yaw, pitch]` preservation, `dayFraction` equivalence across differing `dayLengthS`, and `?class=` `replaceState` URL formatting without reload.
3. Add live `App` ring-update wiring in `apps/web/src/app.ts` (including `sim.on('view')` using the latest swapped `spec`, no worker restart) and add `apps/web/src/flags/instant-class-switch.ts` (`?flags=instant-class-switch`).
4. Add headless browser integration verification testing consecutive `1` -> `5` -> `3` swaps (`0` console/page/GPU errors, `app.spec` + URL + UI `ring.ringClass` + preserved look verified), verify on the Cloudflare preview URL behind `?flags=ui-onboarding-and-privacy,instant-class-switch`, and log results.

## Definition of done

- Both PRs pass `pnpm check`, `node tools/check/src/cli.ts`, `@arcward/web build` (confirming initial boot chunk adds no eager `@arcward/worldgen` import), and `@arcward/ui` WCAG 2.2 AA `a11y` checks (`< 0.2 ms/panel`).
- Pressing `1`–`5` or changing `ring-picker` with `"Keep view"` checked swaps `great`/`orbital`/`tuned`/`small`/`bishop` live via `setRing` without reloading the page, keeping camera `[yaw, pitch]`, elevation above ground (in `fly`, or dry ground placement in `walk`), and `dayFraction` intact while updating `?class=<id>` via `replaceState`.
- `?flags=shader-debug` `1`–`4` debug shortcuts and text-input typing continue to work unintercepted.
- Verified on the Cloudflare preview URL behind `?flags=ui-onboarding-and-privacy,instant-class-switch`.

## Out of scope

- Adaptive luminance HUD scrim (`#166`) and Pocket Theodolite (`#211`, already merged in `PR #603`).
- Resetting or migrating saved Ring Atlas entries across classes (each ring class keeps its distinct `ringKey` in `app-atlas-store`).
- Cross-ring animated zoom transitions or keeping user-placed terrain dig edits across different ring classes.
