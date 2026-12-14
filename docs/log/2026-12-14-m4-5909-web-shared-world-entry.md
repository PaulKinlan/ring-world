# 2026-12-14 — `#5909` (`web-shared-world-entry`)

- **Task:** `docs/tasks/web-shared-world-entry.md` (Issue `#5909`)
- **Decision:** `docs/decisions/2026-12-13-shared-world-solo-by-default.md` (Option a)
- **Depends on:** `#5907` (`web-shared-worlds-bundle`, merged at `9f0eeb56f`)

## Summary of Changes

1. **`apps/web/src/shared-directory/model.ts` & `shared-directory.test.ts`:**
   - Extended `SharedDirectoryEntry` and `parseDirectoryResponse` to extract `explorerCount` (reading `explorerCount`/`explorer_count`/`explorers`/`activeExplorers`/`active_explorers` or `humanCount + agentCount`, defaulting to `0`) and preserve canonical `canonicalRingKey` (`<gen>:<16-hex>:<hash>`) alongside sanitized slug matching.
2. **`apps/web/src/shared-world/entry.ts`:**
   - Implemented `buildSharedWorldSwitchUrl` using `app.readCurrentView()`/`readLiveView()`, `addressFromView()`, `toSharedAddress()`, `toUntouchedAddress()`, and `formatAddress()`, preserving exact ring, sector/region, `(x, y)` coordinates, `look` `[yaw, pitch]`, time `t`, overrides, and non-shared flags/query parameters (`q`, `telemetry`, `dev`, `terrainVersion`, `mode`) while stripping shared-only flags when returning 1-click to solo (`/r/`).
   - Implemented `findRingExplorerCount` & `formatExplorerCountLabel` and `attachSharedWorldEntry`, mounting `.aw-sw-entry`:
     - On `/` and `/r/<ring>`: keeps solo mode intact with **zero** `/_/w/directory` network requests at rest or across `onRingChange`; renders a compact `"Explore with others"` pill button that lazily queries `GET /_/w/directory` only when opened, displays `"N explorers on this ring"` when `explorerCount > 0` (hiding cleanly when `0` or unavailable), and moves into `/w/<ring>/...` on confirm.
     - On `/w/<ring>`: renders a direct 1-click `"Back to solo"` pill returning to `/r/<ring>/...` at the exact live place, look, and time.
     - Enforces zero `innerHTML`, zero `!important`, 5-selector Clean View suppression (`html.aw-clean`, `body.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`), `@media (forced-colors: active)`, `@media (prefers-reduced-motion: reduce)`, Escape focus-restore, and top-center pill stacking yields (`1440×900` + phone landscape `<= 450px` height).
3. **`apps/web/src/flags/ui-onboarding-and-privacy/mount.ts`:**
   - Lazily loads `../../shared-world/entry.ts` via `mountLazyFlag` alongside `exploration-history/shell.ts` so `/` cold-boot static bundle size increases by `0` bytes.
4. **Tests:**
   - `apps/web/src/shared-world/entry.test.ts`: verifies `/r/` -> `/w/` & 1-click `/w/` -> `/r/` pose/look/time preservation, zero `/_/w/directory` requests until open, explorer count visibility/hiding (`0` / HTTP 503), keyboard Escape + focus return, and Clean View / forced-colors CSS hygiene.
   - `apps/web/src/shared-world/entry.browser.test.ts`: Chromium layout, overlap, Clean View, zero-network, and navigation checks at `1440×900` and `844×390` phone landscape.

## Verification

- Stage 1 (`--browser=none`): pending exact-head `pnpm check --strict --browser=none` run after commit.
- Stage 2 (`[chromium-slot]`): pending allocation for browser/WebGPU checks and `1440×900` + phone landscape screenshots.
