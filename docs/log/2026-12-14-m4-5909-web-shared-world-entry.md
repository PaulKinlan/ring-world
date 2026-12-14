# 2026-12-14 — `#5909` (`web-shared-world-entry`)

- **Task:** `docs/tasks/web-shared-world-entry.md` (Issue `#5909`)
- **Decision:** `docs/decisions/2026-12-13-shared-world-solo-by-default.md` (Option a)
- **Depends on:** `#5907` (`web-shared-worlds-bundle`, merged onto `main` at `9f0eeb56f`), merged latest `origin/main` (`0c8646804`, incl. `#5908` & `#6190` fix).

## Summary of Changes

1. **`apps/web/src/shared-directory/explorers.ts` & `apps/web/src/shared-directory/model.ts` & `shared-directory.test.ts`:**
   - Added `parseDirectoryExplorerMeta`, `safeCanonicalRingKey`, `formatExplorerCountLabel`, and `toNonNegInt` in `explorers.ts` (`56` LOC), keeping `model.ts` at its frozen cap (`613` LOC).
   - Extended `SharedDirectoryEntry` and `parseDirectoryResponse` to extract `explorerCount` (reading `explorerCount`/`explorer_count`/`explorers`/`activeExplorers`/`active_explorers` or `humanCount + agentCount`, defaulting to `0`) and preserve canonical `canonicalRingKey` (`<gen>:<16-hex>:<hash>`).
2. **`apps/web/src/shared-world/entry.ts` (`494` LOC):**
   - Implemented `buildSharedWorldSwitchUrl` using `app.readCurrentView()`/`readLiveView()`, `addressFromView()`, `toSharedAddress()`, `toUntouchedAddress()`, and `formatAddress()`, preserving exact ring, sector/region, `(x, y)` coordinates, `look` `[yaw, pitch]`, time `t`, overrides, and non-shared flags/query parameters (`q`, `telemetry`, `dev`, `terrainVersion`, `mode`) while stripping shared-only flags when returning 1-click to solo (`/r/`).
   - Implemented `findRingExplorerCount` and `attachSharedWorldEntry`, mounting `.aw-sw-entry`:
     - On `/` and `/r/<ring>`: keeps solo mode intact with **zero** `/_/w/directory` network requests at rest or across `onRingChange`; renders a compact `"Explore with others"` pill button that lazily queries `GET /_/w/directory` only when opened, displays `"N explorers on this ring"` when `explorerCount > 0` (hiding cleanly when `0` or unavailable), and moves into `/w/<ring>/...` on confirm.
     - On `/w/<ring>`: renders a direct 1-click `"Back to solo"` pill returning to `/r/<ring>/...` at the exact live place, look, and time, yielding cleanly below `.aw-live-presence` / `.aw-sd-host`.
     - Enforces zero `innerHTML`, zero `!important`, 5-selector Clean View suppression (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`), `@media (forced-colors: active)`, `@media (prefers-reduced-motion: reduce)`, Escape focus-restore, and top-center pill stacking yields (`1440×900` + phone landscape `<= 450px` height).
3. **`apps/web/src/flags/ui-onboarding-and-privacy/mount.ts`:**
   - Lazily loads `../../shared-world/entry.ts` via `mountLazyFlag` alongside `exploration-history/shell.ts` so `/` cold-boot static bundle size increases by `0` bytes.
4. **Tests:**
   - `apps/web/src/shared-world/entry.test.ts`: verifies `/r/` -> `/w/` & 1-click `/w/` -> `/r/` pose/look/time preservation, zero `/_/w/directory` requests until open, explorer count visibility/hiding (`0` / HTTP 503), keyboard Escape + focus return, and Clean View / forced-colors CSS hygiene.
   - `apps/web/src/shared-world/entry.browser.test.ts`: Chromium layout, `0px` HUD overlap against compass and `.aw-live-presence` at `1440×900` desktop and `844×390` phone landscape (verified in Chromium without committing binary PNGs per `#5306`), Clean View, zero-network `/r/`, and `/r/` <-> `/w/` round-trip checks.

## Verification

- **Stage 1 (`--browser=none` on `9b8df302c`):** `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 9b8df302c in 28 s` (`repo checks` 2.7 s, `@arcward/web:typecheck`, `@arcward/web:lint` 1754 files, `@arcward/web:test:node` 452/452 / 2693/2693, `@arcward/web:build`, `bundle-budget: passed`).
- **Pre-Stage-2 targeted Chromium check (after merging `0c8646804`):** `minimal-hud.browser.test.ts` `5/5`, `entry.browser.test.ts` `1/1`, `shared-worlds.browser.test.ts` `3/3` (`6.57 s`).
- **Stage 2 (`pnpm check --strict`):** running on final merged commit head.
