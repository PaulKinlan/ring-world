# Work Log: `onboarding-boot` Cold-Boot Bundle Diet (`Refs #5374, Refs #4765`)

- **Date:** 2026-12-12
- **Branch:** `antigravity/perf-5374-onboarding-boot-diet`
- **Issue refs:** `Refs #5374, Refs #4765` (Deep Sweep Rank #2: `apps/web` `onboarding-boot` cold-boot chunk diet)

## Problem & Baseline

On `origin/main` (`fd8fb8758`), `apps/web` cold-boot UI bundle `onboarding-boot-BsmUgJZ5.js` weighed **`323,557 B` raw (`84,085 B` gzip level 9; Vite `323.55 kB │ gzip: 84.46 kB`)** because `EAGER_PANELS` (18 panels) eagerly included:

1. Five panels invisible on bare `/` desktop first paint (`atlas`, `mobile-menu`, `perf-hud`, `survey-readout`, `touch-controls`).
2. Full modal/drawer DOM builders, heavy guides/calculators, SVG/export helpers, and full stylesheets inside five eager trigger panels (`help`, `options`, `tool-dock`, `ring-picker`, `share`). Note `help` (`HELP_CONTROL_SECTIONS`) and `options` (`OPTIONS_QUICK_LAUNCHERS`) also pulled large `types.ts` frozen arrays into `onboarding-boot` via `Object.freeze(...)`.

## Changes (Strictly Disjoint Scope Inside `packages/ui/src/`)

1. **Conditional Lazy Panel Splitting (`packages/ui/src/conditional-stub.ts`, `lazy.ts`, `mount.ts`, `panels/touch-controls/panel.ts`):**
   - Moved `atlas`, `mobile-menu`, `perf-hud` (`toggled: true`, `bufferRecords: 'perf'` cap `128`), `survey-readout`, and `touch-controls` from `EAGER_PANELS` (`18 -> 13`) into `CONDITIONAL_PANEL_SPECS` via `installConditionalStub`.
   - Kept `el.hidden` synced when toggling `perf-hud` mid-load (`replay setVisible`), buffered perf `ObsRecord` batches (`<= 128`) pre-mount, and added `dataset.awTouchSeen` first-touch relay on `touch-controls`.
   - Fixed pre-existing `b.kind` sorting bug in `lazy.ts` (`resolveMountEntries`).
2. **Lazy Modal Dialog Hydration (`packages/ui/src/panels/{help,options,tool-dock}/`):**
   - Extracted `guards.ts`, `trigger-style.ts` (minimal ref-counted trigger pill + `.aw-clean` + `forced-colors` CSS, upgraded on open), `css.ts`, and `dialog.ts` (`options/dialog-sections.ts` keeps every file `<= 593` LOC).
   - Preserved bare `/` first-paint pill buttons, empty `<dialog closedby="any">` shells, keyboard shortcuts (`?`, `,`, `/`), `#aw-hdr-sky-row` insertion order via `dialog.prepend`, prewarm on `pointerenter`/`focus`, and `isDestroyed()` mid-load guards.
3. **Lazy Drawer / SVG / Action Hydration (`packages/ui/src/panels/{ring-picker,share}/`):**
   - Split `ring-picker` into `trigger-style.ts` + lazy `css.ts`, `orrery-ui.ts` (imports `orrery.ts`), and `tour-ui.ts` (imports `tour.ts` only when `?tour=1`, `sessionStorage`, or Tour button activates), preserving `orderedTourPresets` (`Digit1-9`), `select`, `New world`, `Keep view`, and `Habitat` synchronously.
   - Split `share` into `trigger-style.ts` + lazy `css.ts`, `actions.ts` (`Photo` PNG capture & `Live` `/w/` handlers), and `bookmarks-ui.ts` (imports `bookmarks.ts` on drawer open, `Save`/`KeyB`, or non-empty storage), preserving synchronous pill buttons, `.aw-link` fallback, `.aw-bm-toggle`/`.aw-bm-save` anchors, and `KeyB` Clean View / `signal-cairns` / editable / modal guards.

## Bundle Measurement (`apps/web` Production Build)

| Metric | Baseline (`fd8fb8758`) | After Diet (`d7456acba` + patch) | Delta |
| --- | --- | --- | --- |
| `onboarding-boot-*.js` raw bytes | `323,557 B` (`323.55 kB`) | `187,731 B` (`187.73 kB`) | **`-135,826 B` (`-42.0%`)** |
| `onboarding-boot-*.js` gzip (Node zlib L9) | `84,085 B` | `49,648 B` | **`-34,437 B` (`-41.0%`)** |
| `onboarding-boot-*.js` gzip (Vite display) | `84.46 kB` | `50.01 kB` | **`-34.45 kB` (`-40.8%`)** |
| `EAGER_PANELS` count | `18` | `13` | `-5` panels |

## Verification

- Added unit coverage in `packages/ui/src/lazy.test.ts` (`perf-hud` `toggled` conditional stub bounded `128`-record buffering + mid-load `setVisible` replay) and Chromium integration coverage in `packages/ui/src/lazy.browser.test.ts` (conditional `perf-hud` + `touch-controls` cold-boot dormancy & replay, lazy `#aw-help-style` upgrade).
- Updated panel unit/browser tests (`help`, `options`, `tool-dock`, `ring-picker`, `share`, `mobile-layout`) to await async lazy dialog/drawer hydration where applicable while keeping forbidden tests untouched.
- Pending Part-1 strict off-GPU check (`TURBO_FORCE=true pnpm check --strict --browser=none`) and Part-2 `[chromium-slot]` full uncached check (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`).
