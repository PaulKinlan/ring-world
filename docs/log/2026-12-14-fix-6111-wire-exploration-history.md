# 2026-12-14 — `fix(web,ui)` Wire Unified Exploration History (`#5983`) into Live UI Shell (`#6111`)

- **Branch:** `antigravity/fix-6111-wire-exploration-history`
- **Issue:** `#6111`
- **Pull request:** `#6113`

## Scope & Decisions
- Checked `apps/web/src/skeleton/wire.test.ts:363` and confirmed `field-guide` (`apps/web/src/flags/field-guide.ts`) was previously demoted out of `SKELETON_DEFAULT_FLAGS`, so bare `/` and `/w/` pages would still lack Exploration History if wired only there. Per coordination (`#15217`), placed the lazy idle `mountLazyFlag` wire in default-on core flag `apps/web/src/flags/ui-onboarding-and-privacy/mount.ts` (`group: 'core'`, active on bare `/`, `/w/`, and mobile/low starts without adding an opt-in URL flag or touching `README.md` / `skeleton/**` / `packages/core`).

## Summary of Changes

1. **Lazy Core Shell Wiring (`apps/web/src/exploration-history/shell.ts`, `public.ts`, `flags/ui-onboarding-and-privacy/mount.ts`):**
   - Added `attachExplorationHistoryShell(app)` returning a full cleanup callback, mounted via `mountLazyFlag(() => import('../../exploration-history/shell.ts'), ...)` in `apps/web/src/flags/ui-onboarding-and-privacy/mount.ts`.
   - Deferred `../skeleton/spa-ring-nav.ts` (`navigateRingUrl`) dynamic import until confirmed travel (`onConfirmTravel`), uses synchronous `ringKey` (sharing `packages/ringspec/src/key.ts` already in `boot-shell` without forcing barrel chunking into `lazy-shared`), and resolves known generator IDs synchronously via `JOURNAL_GENERATOR_LABELS` + active `app.spec?.generator` instead of `import('@arcward/worldgen')`, preserving `bundle-diet.test.ts`, `vite.config.test.ts` (`bootClosure=63`, zero `worldgen-shared` on bare `/`), `worklet-dist.test.ts` (`preloads=10`, `build=2207ms`), and `bundle-budget`.
   - Added read-only lazy thumbnail blob loader `loadDayPostcardObjectUrl` in `apps/web/src/exploration-history/sources-idb.ts` for `day-postcard:<date>:<idx>` entries.

2. **Live `onRingChange` Refresh & Concurrency Guard (`apps/web/src/exploration-history/boot.ts`):**
   - Added optional `onRingChange` subscription to `ExplorationHistoryControllerOptions` so switching worlds while Exploration History is open immediately refreshes rendered ring entries, with `0` scans while closed and full unsubscription on `dispose()`.
   - Added monotonic `loadSeq` guard in `loadAndRender()` so out-of-order async snapshot reads cannot overwrite newer ring updates.

3. **Zero-Boot DOM Drawer Deferral, Clean View & Trigger Fix (`apps/web/src/exploration-history/panel.ts`):**
   - Deferred creation of `<dialog>` inner DOM (`head`, filter pills, search input, confirm bar, list/errors containers) and dialog listeners until `ensureBodyBuilt()` on first open/interaction (`dialog.children.length === 0` at boot).
   - Wired `onOpen` callback on `button.aw-eh-trigger` click so clicking the live UI launcher immediately hydrates the browser snapshot.
   - Included `CLEAN_VIEW_CSS` (`html.aw-clean`, `body.aw-clean`, `.aw-clean` -> `display: none`) directly in `panel.ts` (`556` LOC) so `flags/clean-view-coverage.test.ts` validates Clean View suppression across all default-on UI surfaces.

4. **HUD Layering, Restraint & Mobile `390x844` / Phone Layout (`apps/web/src/exploration-history/styles.ts`):**
   - Elevated `.aw-eh-host:has(dialog.aw-eh-dialog[open])` and `dialog.aw-eh-dialog` onto `var(--aw-z-hud-popover, 50)` above `#arcward-ui` (`30`), keeping the resting launcher at `var(--aw-z-hud-pill, 15)`.
   - Styled the desktop fine-pointer launcher pill unobtrusively (`min-height: 32px; padding: 6px 12px; font-size: 12px`), expanded coarse/mobile touch targets to `min-height: 44px` (`@media (max-width: 640px), (pointer: coarse)`), added optional `.aw-fa-host` / `.aw-rf-dock` yield offsets, and added `.aw-ui.aw-phone` portrait/landscape rules keeping the launcher clear of both lower-60% thumb zones (`top: 422px` `.aw-fg-host` compatibility preserved at `top: 368px`).

5. **Regression Tests (`apps/web/src/exploration-history/exploration-history.test.ts`, `exploration-history.browser.test.ts`):**
   - Added unit tests covering lazy dialog DOM deferral, trigger-click snapshot loading, live `onRingChange` updates while open + `0` closed scans, `loadSeq` race protection, clean `dispose()` teardown, CSS z-ladder/`44px`/phone guards, and `attachExplorationHistoryShell`.
   - Added Chromium real-DOM tests covering desktop `1440x900`, `390x844` non-overlap against `#arcward-ui` / `.aw-fg-host` (`422px`) / touch controls, `.aw-ui.aw-phone` portrait & landscape thumb-zone clearance, live `onRingChange`, and `ui-onboarding-and-privacy` lazy wiring.

## Measurements
- **Stage 1 Off-GPU (`--browser=none`, commit `3bc86a46d`):** `repo checks` `23/23` (`7.1 s`), `@arcward/web:lint` (`1733` files, `0` fixes), `@arcward/web:test:node` `447/447` files / `2651/2651` tests (`23.97s`), `bundle-budget: passed`, `dev/worklet-dist.test.ts` (`build=2207ms`, `worklets=34`, `jsAssets=782`, `preloads=10`, `bootClosure=63`), total `72 s`.
