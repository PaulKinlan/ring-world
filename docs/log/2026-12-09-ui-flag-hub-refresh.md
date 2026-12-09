# 2026-12-09 — `ui-flag-hub` Refresh (`#1597`, extending `#1414`)

Tool / model: `antigravity gemini-flash-next` (`ui-craft`)

## What I did

1. Opened `#1597` (`feat(ui/flag-hub): add ?flags=gear, ?flags=audio-stings & interactive workbench quick-links to Flag Hub catalog`) per `@coordinator` `#3877`, claimed it, and branched from `origin/main` (`62d1d916`).
2. Expanded `FLAG_HUB_CATALOG` in [types.ts](../../packages/ui/src/panels/flag-hub/types.ts) to **54 unique curated feature flags** across all 5 milestones so every registered `?flags=...` entry on `main` + `?flags=gear` (`PR #1483`) + `?flags=system-space` is cleanly categorized (keeping `'other'` reserved strictly for unknown runtime `availableFlags`):
   - **M2 Craft & Audio (`8`):** `craft`, `chord-drive`, `audio-soundscape`, `audio-stings`, `audio-ambience`, `digging`, `scale-guide`, `arch-sightlines`.
   - **M3 Living Ring (`12`):** `fauna`, `ecology`, `overview-plants`, `micro-life`, `weather`, `weather-precip`, `terminator-weather`, `ring-thermals`, `sky-delighters`, `sky-arch-beacons`, `sky-living-artefact-signals`, `class-atmosphere`.
   - **M4 Transit / Lore / Building (`10`):** `transit`, `underground-caves`, `caves-lighting`, `lore-decoder`, `field-journal`, `physical-artifacts`, `echo-stones`, `signal-cairns`, `world-markings`, `building`.
   - **M5 Survival, Gear & Comfort (`15`):** `survival`, `gear`, `a11y-settings`, `quick-jump`, `next-overlook`, `instant-class-switch`, `postcard`, `ui-survey-callouts`, `ui-atlas-and-waypoints`, `ui-adaptive-scrim`, `ui-onboarding-and-privacy`, `ui-mobile-layout`, `input-touch-and-drag-look`, `mobile-shell`, `mobile-quality-tier`.
   - **M6 Beyond the Ring & Dev (`9`):** `system-space`, `render-hifi`, `atmo-hifi`, `shader-debug`, `crash-replay`, `worldgen-notable-features`, `app-atlas-store`, `app-sector-link-landing`, `copy-snapshots`.
3. Enriched `FLAG_HUB_PRESETS`:
   - Added `'gear'` to `Survival + Building` (`survival`, `gear`, `building`, `digging`, `weather`, `caves-lighting`).
   - Added `Full Field Showcase` (`gear`, `survival`, `audio-stings`, `audio-soundscape`, `caves-lighting`, `transit`, `building`, `fauna`, `weather`).
4. Added interactive local dev/workbench quick-links (`FLAG_HUB_WORKBENCHES`, `FlagHubWorkbench`, `sanitizeWorkbenchHref`, plus `Detail.workbenches` override) in [types.ts](../../packages/ui/src/panels/flag-hub/types.ts), [panel.ts](../../packages/ui/src/panels/flag-hub/panel.ts), and re-exported them cleanly in [index.ts](../../packages/ui/src/index.ts).
   - `sanitizeWorkbenchHref` restricts `href` strictly to safe `/wb/...` paths (`^\/wb(?:\/(?:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*\/?)?)?$`), rejecting `..`, `//`, `\\`, and non-`/wb/` URLs.
   - Added high-contrast (`>= 4.5:1`), `@media (forced-colors: active)` and `box-sizing: border-box` rules while preserving `0` form inputs, `0` DOM/style nodes when dormant, and `0` per-frame work.
5. Updated [flag-hub.test.ts](../../packages/ui/src/panels/flag-hub/flag-hub.test.ts) and [flag-hub.browser.test.ts](../../packages/ui/src/panels/flag-hub/flag-hub.browser.test.ts).

## Verification & Measurements

- `pnpm --filter @arcward/ui lint` (`biome check .`, `168` files): **0 warnings / 0 errors**.
- `pnpm --filter @arcward/ui typecheck` (`tsc --noEmit`): **PASS**.
- `pnpm --filter @arcward/ui exec vitest run --project node`: **`34/34` files (`136/136` tests) PASS** (`454 ms`).
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/flag-hub/flag-hub.browser.test.ts src/a11y.browser.test.ts src/layout-overlap.browser.test.ts src/mount.browser.test.ts`: **`4/4` files (`34/34` tests) PASS (`5.82 s`)**:
  - `layout-overlap`: `4/4` (`47 ms`)
  - `a11y`: `6/6` (`370 ms`)
  - `flag-hub`: `2/2` (`522 ms`), WCAG `>= 4.5:1` across all presets, chips & workbench quick-links, `200%` `--aw-scale` viewport fit
  - `mount`: `22/22` (`4.52 s`), `flag-hub` panel `0.0001 ms/frame`
  - **Budget (`measureBudget`, Chromium `runnerFactor=1.00`):**
    - `dormant = 0.00102 ms/call` (budget `<= 0.020 ms`, Rule-9 CI ceiling `0.200 ms`)
    - `active = 0.00995 ms/call` (budget `<= 0.200 ms`, Rule-9 CI ceiling `2.000 ms`)
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`).
- `pnpm --filter @arcward/web typecheck` & `pnpm --filter @arcward/web build` (`682` modules, `942 ms`): **PASS**.
- Also verified `@arcward/web` `src/flag-hub/boot.test.ts` + `src/flags/flag-hub.test.ts`: **PASS**.
