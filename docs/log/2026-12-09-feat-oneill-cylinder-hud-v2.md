# Session Log — O'Neill Cylinder HUD v2 (`?flags=oneill-cylinder`, Refs `#2219`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Date:** `2026-12-09`
- **Branch:** `antigravity/feat-oneill-cylinder-hud-v2`
- **Scope (`5` files, strictly inside `apps/web/src/oneill-cylinder/**` + this log):**
  - `apps/web/src/oneill-cylinder/model.ts` (new)
  - `apps/web/src/oneill-cylinder/boot.ts`
  - `apps/web/src/oneill-cylinder/boot.test.ts`
  - `apps/web/src/oneill-cylinder/boot.browser.test.ts` (new)
  - `docs/log/2026-12-09-feat-oneill-cylinder-hud-v2.md`
  - Zero edits to `apps/web/src/flags/oneill-cylinder.ts`, `packages/core`, `packages/ui`, `habitat-telemetry/`, `ring-atlas/`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills; `.aw-oneill-pill` class name, `top: 64px` height/position, and `[hidden]` behavior preserved byte-for-byte so `#2898` & `#2938` `:has(.aw-oneill-pill:not([hidden]))` selectors stay 100% intact.

## What Changed

1. **Pure O'Neill Telemetry, Strip Normalization & Warp Pose Math (`model.ts`):**
   - `resolveOneillHudBandPairs(spec)` normalizes both even (`bands: 6`) and odd (`bands: 3`) Option B specs identically to `3` pairs (`3L+3W` alternating strips), returning `0` on Open Ring & Option A.
   - `buildOneillHudReadout(spec, pos)` computes habitat class (`Island Three · 3+3 Banded`, `Island Three · Option A`, `Rama · 49 km`, `Open Ring`), live Option B strip label (`Land Strip k/3` vs `Window Strip k/3` / `Continuous Land`), cylinder radius `R`, length `W`, circumference `C`, altitude, and effective spin gravity `g(h) = g_surface * max(0, 1 - h / R)`.
   - `buildLandStripWarpPose(spec, 1 | 2 | 3, pos)` & `buildAxisVistaWarpPose(spec, pos)` compute safe fly-mode teleports centered in Land Strip 1/2/3 (`1/12`, `5/12`, `9/12` circumference) and Zero-G Axis Vista (`0.72 R`, clamped strictly `<= 0.85 R` and snapped off glass window strips onto solid land).
   - `buildOneillPresetUrl(presetId, search, pathname)` builds shareable deep links preserving active flags and pathname.
2. **Expandable Inspector Popover Anchored Below `.aw-oneill-pill` (`boot.ts`):**
   - Adds an inline `Inspector ▾` toggle button inside existing `.aw-oneill-pill` (zero height change, zero new HUD pills) expanding `div#aw-oneill-inspector.aw-oneill-popover` (`top: 108px`, `role="region"`) with live Option B strip / `R` / `W` / `g(h)` readout, 1-click **Land Strip 1 / 2 / 3** & **Zero-G Axis Vista (`0.72 R`)** warps, and **Habitat Preset Switcher Links** (`Island Three 3+3 Banded` | `Island Three Option A` | `Rama 49 km`) that hot-swap live on left-click while preserving native `<a href>` link behavior.
   - Zero `innerHTML`, WCAG 2.2 AA `>= 4.5:1`, `@media (forced-colors: active)`, `@media (prefers-reduced-motion: reduce)`, `#5106`-clean CSS (`html.aw-clean` + `body:has(.aw-ui.aw-clean)`), capture-phase `Escape` respecting modals/IME/editable targets/Clean View, ref-counted `<style>` cleanup, and full idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `ui-hygiene`, `test-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)**
- `biome check apps/web/src/oneill-cylinder/`: **PASS (`4` files, `0` issues)**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`src/oneill-cylinder/boot.test.ts`, `src/skeleton/bundle-diet.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`): **4/4 files, 19/19 tests PASS (`2.27 s`)**
- `@arcward/web` Chromium (`--project chromium-isolated src/oneill-cylinder/boot.browser.test.ts src/habitat-telemetry/habitat-telemetry.browser.test.ts`): **2/2 files, 2/2 tests PASS (`11 ms` + `9 ms`)**
- `vite build apps/web`: **PASS (`1,723` modules, `1.21 s`)**
