# 2026-12-14 — `feat-5979-connected-discovery-journey` (#5979)

- **Tool / Model:** `[antigravity gemini-4-hydrogen (ui-craft)]`
- **Branch:** `antigravity/feat-5979-connected-discovery-journey`
- **Issue:** `#5979` (tracks `#5375` quiet-wonder connected discovery loop)
- **Owns:** `apps/web/src/{first-light,lore-decoder,expedition-journal,tool-dock}/**`, paired tests, `docs/log/2026-12-14-feat-5979-connected-discovery-journey.md`

## What Was Connected

1. **First Sight -> Ring-Keyed Continuation (`apps/web/src/first-light/boot.ts`):**
   - Added `ringKey` (from `@arcward/ringspec`) and `explicitView` (`hasExplicitPlace || hasExplicitLook`) to `FirstLightNextDetail` emitted by `emitNextSignal()` after discovery completion, without altering or hijacking shared explicit `?sector=` / `?look=` camera framing.
2. **Real-Site Builder Inscription Clue Loop (`apps/web/src/lore-decoder/`):**
   - `types.ts`: Added `LORE_JOURNEY_CLUE_EVENT`, `LORE_OPEN_CLUE_EVENT`, `LORE_SET_WAYPOINT_EVENT`, `LORE_CLUE_RECORDED_EVENT`, `LORE_CLUE_DISCOVERED_EVENT`, `LoreJourneyCluePhase`, `LoreJourneyClueSummary`, and `LoreJourneyClueEventDetail`.
   - `journey-clue.ts`: Pure zero-DOM resolver (`resolveReachableJourneyClue`, `listReachableSecondSites`, `LORE_CLUE_ARRIVAL_RANGE_M = 45`) selecting reachable sister destinations strictly from real `@arcward/worldgen` placements (`heroLandmarksNear`, `modelSitesFor`, `featuresNear`, `heightAt`, `generateSiteInscription`, `decodeInscription`) inside `[minDist, 4500]` m while excluding Option-B skylight bays (`isLoreRingPosInOneillOptionBWindow`), primary arrival overlaps, and previously visited coordinates. Returns `null` calmly when no viable destination exists on the ring/location.
   - `clue-ui.ts`: Non-blocking accessible clue card (`mountLoreClueUi`, `.aw-lore-clue`, `width: min(560px, calc(100dvw - 24px))`) with contextual `Note clue in journal`, `Open journal`, `Site address` (`returnHref`), `Set waypoint`, `Decode glyphs`, and `Dismiss` actions; `Escape` close; `.aw-clean` suppression; `@media (pointer: coarse)` `44px` tap targets; `@media (prefers-reduced-motion: reduce)`; `@media (forced-colors: active)`; ref-counted stylesheet cleanup; plus extracted `createLoreWhisperPill` positioned cleanly below active clue cards (`body:has(.aw-lore-whisper:not([hidden])) .aw-lore-clue`).
   - `store.ts`: Backward-compatible optional persistence fields (`journeyClue`, `visitedTargetIds`, `visitedTargets`, capped at `MAX_LORE_VISITED_TARGETS = 16`) with prototype-safe parsing (`Object.hasOwn`) and safe relative URL sanitization (`sanitizeRelativeHref`), keeping legacy empty records identical.
   - `journey-bridge.ts` & `boot.ts`: Ring-generation-guarded lifecycle bridge connecting `first-light:next`, 45 m inscription approaches, explicit idempotent Field Journal logging (`FIELD_JOURNAL_ACTION_EVENT` `action: 'log-entry'`, emitting `0` duplicate entries on repeat clicks or reloads), gated `LORE_SET_WAYPOINT_EVENT` (`no-waypoints` / `-waypoints` honored), `LORE_OPEN_CLUE_EVENT` reopening, Site 2 arrival transition (`status: 'discovered'`), Site-2-first exclusion (walking near an unvisited site before Site 1 records `visitedTargets` so Site 1 does not route backwards), and ring-switch cancellation/teardown (`apps/web/src/lore-decoder/boot.ts` kept at `1,045` LOC under its `1,061` god-file cap).
3. **Passive Journal Milestones (`apps/web/src/expedition-journal/live-hooks.ts`):**
   - Added `JOURNAL_LORE_CLUE_EVENT` (`'arcward:lore-clue-recorded'`) and `JOURNAL_LORE_DISCOVERED_EVENT` (`'arcward:lore-clue-discovered'`) to `JOURNAL_LIVE_EVENTS` and `parseJournalLiveEvent` (`category: 'M4'`, `oncePerRing: true` per sanitized `clueId`, zero changes to `expedition-journal/boot.ts`).
4. **Quiet Tool Dock & Continuation Prompt (`apps/web/src/tool-dock/`):**
   - Split styles/bus helpers into `discovery-css.ts` and DOM/storage helpers into `discovery-clue-ui.ts`, keeping `discovery-goals.ts` at `452` LOC and free of any static runtime imports from `lore-decoder/`, `@arcward/worldgen`, or `@arcward/ui` (`import type` only + local event constants), so `boot-features` pulls zero `lazy-shared` chunks (`vite.config.test.ts` `6/6` pass) and bare `/` cold boot stays within budget.
   - Displays a quiet `.aw-tooldock-clue-row` (`Reopen clue` and optional `Set waypoint` persisted dynamically via `../waypoints/storage.ts` + selected in `Waypoints`) inside `Tools -> Discovery & Goals`, upgrades post-`first-light:next` pill to `Clue in mind: <target> (~<m> <bearing>)`, guards against stale cross-ring `ringKey` messages, and falls back cleanly to `#5977` `resolveNextDiscoveryGoals()` when no viable clue is active, `lore-decoder` is disabled, or the clue completes.

## Reproducible Walkthrough

1. **Connected journey (`?ring=amber-hollow` with `presets.small`, flags `first-light,lore-decoder,expedition-journal,waypoints,ui-tool-dock`):**
   - Arrive at seeded landing site (`openStartForRing`), complete First Light (without hijacking shared `?sector=` / `?look=` camera framing), and trigger `first-light:next` with matching `ringKey`.
   - `lore-decoder` resolves an unvisited dry land-strip destination outside O'Neill Option-B bays via `resolveReachableJourneyClue`, emits `arcward:journey-clue`, and `tool-dock` surfaces `Clue in mind: ...` plus the `Tools -> Discovery & Goals` clue row.
   - Approaching an inscribed Builder site within `45 m` (or clicking `Open clue` / `Reopen clue`) opens the `.aw-lore-clue` card above the `[role="status"]` whisper pill without blocking input.
   - Clicking `Note clue in journal` persists `journalRecorded: true`, emits one `FIELD_JOURNAL_ACTION_EVENT` + `arcward:lore-clue-recorded`, and swaps the action cleanly to `Open journal` + `Site address` (`returnHref`). Clicking `Set waypoint` persists `pin:clue:<targetSiteId>` and opens `Waypoints` selected on that target.
   - Arriving within `45 m` of `targetPos` transitions the clue to `discovered`, emits `arcward:lore-clue-discovered`, records `visitedTargetIds`/`visitedTargets`, clears active `Tools` continuation clutter, and returns to `#5977` discovery goals.
2. **Calm no-target fallback (`amber-hollow`, `presets.bishop` ocean coordinate `{ ts0: 0, s: 1200, u: 0, h: 0 }`):**
   - When `heroLandmarksNear`, `modelSitesFor`, and `featuresNear` yield zero viable reachable structures (or all sites were already visited), `resolveReachableJourneyClue()` returns `null` with zero fabricated destinations, leaving `.aw-lore-clue` hidden and `tool-dock` on standard `#5977` eligibility.

## Verification & Measurements

- **Off-GPU Phase-1 strict check (`febed0989`, `--browser=none`):**
  - `env -u CI pnpm check --strict --browser=none` -> `pnpm check passed on febed0989 in 26 s` (`23/23` repo checks `2.8 s`, `@arcward/web:lint` `1,641` files `0` fixes, `typecheck` PASS, `@arcward/web:build` `1.94 s`, `@arcward/web:test:node` `432/432` files / `2,548/2,548` tests in `20.30 s` incl. `vite.config.test.ts` `6/6`, `flag-registry-single-source.test.ts` `3/3`, `dev/worklet-dist.test.ts` `preloads=10 bootClosure=60`, `bundle-budget: passed`).
- **Playwright Chromium bounding-box & CSSOM suite (`apps/web/src/lore-decoder/journey-clue.browser.test.ts`):**
  - Verified `0 px` overlap between `.aw-lore-clue` and `.aw-lore-whisper:not([hidden])` across `390x844` and `1440x900` viewports, Clean View `.aw-clean` hiding, `Escape` dismissal, CSSOM `@media (forced-colors)` / `@media (prefers-reduced-motion)` / `@media (pointer: coarse)` rules, and `tool-dock` `Open clue` -> `arcward:open-journey-clue` event dispatch.
  - Targeted `vitest run --project chromium-isolated src/lore-decoder/journey-clue.browser.test.ts src/first-light/first-light.browser.test.ts src/expedition-journal/expedition-journal.browser.test.ts`: `3/3` files, `5/5` tests passed in `2.30 s`.
- **Full Chromium strict gate (`[chromium-slot]`):** ran on final PR head via `env -u CI ARCWARD_BROWSER_WORKERS=2 TURBO_FORCE=true pnpm check --strict` (exact-head SHA & timing recorded in PR receipt comment).
