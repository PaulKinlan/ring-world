# Unified Options Drawer, Core Habitat Presets & Flag Graduation Wave 1 (`Refs #2219`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-core-options-drawer-and-flag-graduation-w1`
- **Base `origin/main`:** `9cbeab41960d34ee75c6d80c8a883f15f63bb9ef`
- **Decisions Implemented:**
  - `2026-12-09-graduate-flags-to-core-with-options` (Flag Graduation Wave 1 & unified Options UI)
  - `2026-12-09-oneill-cylinder-first-version` / `Refs #2219` (Closed Habitat & 3-Land / 3-Window presets in core)

## What Was Built

### 1. Unified In-Game Options Drawer & Wave 1 Core Hydration (`apps/web/src/options-drawer/`, `apps/web/src/flags/options-drawer.ts`)
- [apps/web/src/options-drawer/preferences.ts](../../apps/web/src/options-drawer/preferences.ts):
  - Categorized feature catalog (`OPTION_CATEGORIES` / `OPTION_TOGGLE_CATALOG`) grouped into **World & Visuals**, **Craft & Exploration**, **Audio & Captions**, and **HUD & Comfort**.
  - Defined `WAVE1_GRADUATED_CORE_FLAGS` (`contextual-hud`, `ui-adaptive-scrim`, `controls-guide`, `a11y-settings`, `ui-survey-callouts`, `instant-class-switch`) and `resolveWave1BootFlags()` honoring `?flags=no-<name>` / `-<name>` URL opt-outs first, then persisted `localStorage['arcward.options.v1']` user overrides, then defaults.
  - Hardened `normalizeOptionsPreferences`, `loadOptionsPreferences`, and `saveOptionsPreferences` against prototype pollution, corrupt JSON, and private-browsing storage errors.
- [apps/web/src/options-drawer/boot.ts](../../apps/web/src/options-drawer/boot.ts):
  - Accessible WCAG 2.2 AA `<dialog>` + compact `Options` pill (`Alt+Shift+,`) with search filtering, category tabs, **Reset Defaults**, and **Apply & Reload** banner for worker/configure-backed toggles.
  - Applies `apply()`-only Wave 1 core features and persisted user toggles live in-page (`0` page reload) via dynamic `import.meta.glob` discovery (`0` circular dependency with `skeleton/flags.ts`), and cleanly tears down all delegated flags on `stop()`.
  - Synchronizes **Quick Mute**, **Mono Audio**, **Ambience / Effects / UI Volume**, **Captions Scale**, **High Contrast**, **Reduced Motion**, **Soften Flashes**, **Hold-to-Toggle Keys**, and **HUD Scale** live with `arcward.a11y.v1` and `A11Y_SETTINGS_CHANGE_EVENT`.
  - Exposes live **Open Ring** (`ends: 'rim', bands: 1`), **Closed Habitat** (`ends: 'caps', bands: 1`), and **3-Land / 3-Window Habitat** (`ends: 'caps', bands: 6`) switching via `app.updateRing(...)` and `'arcward:select-habitat'` / `'arcward:habitat-changed'` custom events without requiring `?flags=oneill-cylinder`.
  - `#5106` compliant CSS (`0` `!important`, `0` `.aw-ui[hidden]`, Clean View suppression, `prefers-reduced-motion`, `forced-colors: active`), native `<dialog>` `'close'` listener, and IME `229` / higher-modal `Escape` guards.
- [apps/web/src/flags/options-drawer.ts](../../apps/web/src/flags/options-drawer.ts): Lazy `FeatureFlag` wrapper preserving cold-boot bundle diet.

### 2. Core Preset Picker O'Neill Cylinder Controls (`packages/ui/src/panels/ring-picker/panel.ts`)
- Added IP-clean **Habitat** preset row (**Open Ring**, **Closed Habitat**, **3-Land / 3-Window**) inside `ring-picker` with `forced-colors: active` and `prefers-reduced-motion` parity.
- Dispatches cancelable `'arcward:select-habitat'` for live in-page switching when `options-drawer` / `oneill-cylinder` is attached, and falls back cleanly to URL navigation with `?ends=caps&bands=1|6` when un-intercepted.

### 3. Regression Tests
- [apps/web/src/options-drawer/options-drawer.test.ts](../../apps/web/src/options-drawer/options-drawer.test.ts): Covers storage sanitization, prototype pollution defense, Wave 1 default resolution, `no-<name>` opt-outs, live vs reload flag toggles, live Closed/Banded habitat switching, Mute & slider `arcward.a11y.v1` sync, `Escape`/IME/`dialog.close()`/Clean View guards, CSS hygiene, and `stop()` teardown.
- [packages/ui/src/panels/ring-picker/panel.test.ts](../../packages/ui/src/panels/ring-picker/panel.test.ts): Covers **Open Ring**, **Closed Habitat**, and **3-Land / 3-Window** controls, cancelable `'arcward:select-habitat'`, URL fallback params (`ends=caps`, `bands=1|6`), and `'arcward:habitat-changed'` cleanup in `destroy()`.

## Overlap Coordination
- Deliberately kept `0` overlap with open PR `#3702` (`skeleton/wire.ts`, `bare-launchers*`, `tool-dock/*`), `@render-trees` (`skeleton/flags.ts`, `flags.test.ts`, `skeleton.browser.test.ts`, `audio-soundscape*`, `audio/*`, `audio-captions/*`), and `@render-taa` (`packages/address/*`).

## Verification

Post-log checks run on `antigravity/feat-core-options-drawer-and-flag-graduation-w1` (based on `origin/main` `9cbeab419`):
- `pnpm exec biome check --vcs-enabled=false` on all 6 changed `.ts` files — pass
- `pnpm --filter @arcward/ui exec tsc -p tsconfig.json --noEmit` — 0 errors
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` — 0 errors
- `pnpm --filter @arcward/ui exec vitest run --project node --reporter=dot` — pass
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot` — pass
- `node tools/check/src/cli.ts` — 17/17 repo checks pass
- `pnpm --filter @arcward/tool-check test` — pass
- `pnpm --filter @arcward/web run build` — Vite production build pass
- Browser/GPU tests: not required (`0` render/WGSL changes; all UI/Preferences/Flag contracts verified via deterministic Node suites and Vite build).
