# Work Log: `onboarding-boot` Cold-Boot Bundle Diet (`Refs #5374, Refs #4765`)

- **Date:** 2026-12-12
- **Branch:** `antigravity/perf-5374-onboarding-boot-diet`
- **Issue refs:** `Refs #5374, Refs #4765` (Deep Sweep Rank #2: `apps/web` `onboarding-boot` cold-boot chunk diet)

## Problem & Baseline

On `origin/main` (`fd8fb8758`), `apps/web` cold-boot UI bundle `onboarding-boot-BsmUgJZ5.js` weighed **`323,557 B` raw (`84,085 B` gzip level 9; Vite `323.55 kB │ gzip: 84.46 kB`)** because `EAGER_PANELS` (18 panels) eagerly bundled:

1. Five panels invisible on bare `/` desktop first paint (`atlas`, `mobile-menu`, `perf-hud`, `survey-readout`, `touch-controls`).
2. Full modal/drawer DOM builders, heavy guides/calculators, SVG/export helpers, and full stylesheets inside five eager trigger panels (`help`, `options`, `tool-dock`, `ring-picker`, `share`), plus `Object.freeze(...)` arrays (`HELP_CONTROL_SECTIONS`, `OPTIONS_QUICK_LAUNCHERS`) pulled via `types.ts`.

## Changes (Disjoint Scope Inside `packages/ui/src/**` + `perf-profiler.browser.test.ts`)

1. **Conditional Lazy Panel Splitting (`packages/ui/src/conditional-stub.ts`, `lazy.ts`, `mount.ts`, `panels/touch-controls/panel.ts`):**
   - Moved `atlas`, `mobile-menu`, `perf-hud` (`toggled: true`, `bufferRecords: 'perf'` cap `128`), `survey-readout`, and `touch-controls` from `EAGER_PANELS` (`18 -> 13`) into `CONDITIONAL_PANEL_SPECS` via `installConditionalStub`.
   - Synced `el.hidden` and replayed `setVisible` when `perf-hud` is toggled off mid-load, buffered pre-mount perf `ObsRecord` batches (`<= 128`), and added `dataset.awTouchSeen` first-touch relay on `touch-controls`.
   - Fixed pre-existing `b.kind` sorting typo in `lazy.ts` (`resolveMountEntries`).
2. **Lazy Modal Dialog Hydration (`packages/ui/src/panels/{help,options,tool-dock}/`):**
   - Extracted `guards.ts`, ref-counted `trigger-style.ts` (minimal trigger pill + Clean View + `forced-colors` CSS upgraded on open), `css.ts`, and `dialog.ts` (`options/dialog-sections.ts` keeps every file `<= 593` LOC).
   - Preserved bare `/` first-paint pill buttons, `<dialog closedby="any">` shells, `<h2 class="aw-help-title">` for zero-dangling `aria-labelledby` & live `i18n` parity before Help opens, keyboard shortcuts (`?`, `,`, `/`), `#aw-hdr-sky-row` insertion order (`dialog.prepend`), hover/focus prewarm, and `isDestroyed()` mid-load guards.
3. **Lazy Drawer / SVG / Action Hydration (`packages/ui/src/panels/{ring-picker,share}/`):**
   - Split `ring-picker` into `trigger-style.ts` + lazy `css.ts`, `orrery-ui.ts` (`orrery.ts`), and `tour-ui.ts` (`tour.ts` loaded only on `?tour=1`, `sessionStorage`, or Tour click), preserving `orderedTourPresets` (`Digit1-9`), `select`, `New world`, `Keep view`, and `Habitat`.
   - Split `share` into `trigger-style.ts` + lazy `css.ts`, `actions.ts` (`Photo` PNG capture & `Live` `/w/` handlers), and `bookmarks-ui.ts` (`bookmarks.ts` loaded on drawer open, `Save`/`KeyB`, or non-empty storage), preserving synchronous pill buttons, `.aw-link` fallback, `.aw-bm-toggle`/`.aw-bm-save`, and synchronous `KeyB` guards.

## Bundle Measurement (`apps/web` Vite Production Build)

| Metric | Baseline (`fd8fb8758`) | After Diet (`HEAD`) | Delta |
| --- | --- | --- | --- |
| `onboarding-boot-*.js` raw bytes | `323,557 B` (`323.55 kB`) | `187,818 B` (`187.81 kB`) | **`-135,739 B` (`-42.0%`)** |
| `onboarding-boot-*.js` gzip (Node zlib L9) | `84,085 B` | `49,669 B` | **`-34,416 B` (`-40.9%`)** |
| `onboarding-boot-*.js` gzip (Vite display) | `84.46 kB` | `50.02 kB` | **`-34.44 kB` (`-40.8%`)** |
| `EAGER_PANELS` count | `18` | `13` | `-5` panels |

## Verification Summary

- Added unit coverage in `packages/ui/src/lazy.test.ts` (`perf-hud` `toggled` conditional stub bounded `128`-record buffering + mid-load `setVisible` replay) and Chromium integration coverage in `packages/ui/src/lazy.browser.test.ts` (conditional `perf-hud` + `touch-controls` dormancy & `pointerdown` touch relay, lazy `#aw-help-style` upgrade).
- Updated panel unit/browser suites (`help`, `options`, `tool-dock`, `ring-picker`, `share`, `mobile-menu`, `mobile-layout`) and `apps/web/src/perf-profiler/perf-profiler.browser.test.ts` (`expect.poll` for lazy Options `showPerfHud` chip) to await async hydration cleanly.
- Verified with full uncached strict check (`ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict`) and exact SHA receipt posted to PR `#5540`.
