# 2026-12-10 — test(web): add permanent Clean View coverage guard across all default-on flags (Refs #4739)

- **Agent:** `player-controller` (`[antigravity gemini-flash-next]`)
- **Branch:** `antigravity/test-clean-view-coverage-guard`
- **Issue:** `#4739` follow-up prevention guard

## Purpose

Adds `apps/web/src/flags/clean-view-coverage.test.ts` (pure Node Vitest test) so any future flag graduation (`defaultEnabled: true` or `SKELETON_DEFAULT_FLAGS`) that mounts top-level DOM or `position: fixed` UI without explicit Clean View (`aw-clean`) suppression CSS fails `pnpm check --browser=none` before ever reaching `main` or polluting `?benchShot=1` / `H` Clean View.

## What Was Checked

- Resolves the live default-on flag inventory via `allFlags()` + `flagsOn(resolveSkeletonDefaultFlags(new Set()), flags)` (`>= 30` `defaultEnabled: true` flags, `>= 38` flag files, `54` total default-on entries).
- Walks the transitive `apps/web/src/` import graph (static and dynamic `import()`) for each default-on flag, strips JS/CSS comments so comments neither spoof coverage nor cause false positives, and checks every non-allowlisted module that mounts `position: fixed` CSS, `<dialog>.showModal()`, or `body`/`documentElement` DOM nodes.
- Verifies every custom UI module across the default-on flags (`contextual-hud/boot.ts`, `controls-guide/boot.ts`, `expedition-journal/boot.ts`, `field-guide/boot.ts`, `flight-autopilot/boot.ts`, `hud/launcher-dock.ts`, `live-presence/boot.ts`, `mobile/shell.ts`, `perf-profiler/boot.ts`, `photo-mode/ui.ts`, `ring-atlas/boot.ts`, `ring-minimap/boot.ts`, `shared-edits/boot.ts`, `sound-mixer/boot.ts`) plus `skeleton/bare-launchers.ts` contains active `html.aw-clean`, `body.aw-clean`, `.aw-clean`, and `display: none` rules.
- Confirms `ui-onboarding-and-privacy` wires `@arcward/ui`'s `mountUi` and `apps/web/src/bench/entry.ts` applies `applyBenchShotCleanView(document)` before `startSkeleton(...)`.
- Keeps an explicit, commented allowlist (`NON_HUD_DOM_ALLOWLIST`) for the four non-HUD DOM modules (`mobile/quality/unsupported.ts`, `perf-offer/card.ts`, `photo-mode/postcard.ts`, `share/actions.ts`).
- Note on `perf-offer/card.ts` (`lighter-graphics-offer`): gated off for `?q=`, `?scale=fixed`, `?bench=` and only triggers after sustained slow frames on `high`, though it intentionally lacks `.aw-clean` suppression as a system overlay.

## Verification

- `pnpm --filter @arcward/web exec biome check src/flags/clean-view-coverage.test.ts`: clean.
- `pnpm --filter @arcward/web exec tsc --noEmit -p tsconfig.json`: pass.
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/clean-view-coverage.test.ts`: **1/1 file, 3/3 tests** passed (10 ms test time).
- Uncached full `pnpm check` on `cd169400f` (after merging `origin/main` `d1f7fc9af`): **pass in 73 s** (`18/18` repo checks in `3.2 s`; `@arcward/web` lint `970` files, typecheck, build, `test:node` **271/271 files / 1,541/1,541 tests**, `@arcward/web:test:browser` in `51.4 s`: `chromium-isolated` **96/96 files / 256/256 tests**, `vitest.copy.config.ts` 22/23 files / 72/74 tests with pre-existing `skeleton-shared.browser.test.ts` skip).
