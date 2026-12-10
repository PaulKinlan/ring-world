# M4 Shared Worlds `/w/` Live Presence v2 (Seamless `/r/` <-> `/w/` Toggle, Live Human & AI Co-Explorer Roster Drawer & 1-Click `/w/` Invite Link)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-m4-live-presence-v2`

## What Changed
Strictly inside `apps/web/src/live-presence/{coexplore.ts,boot.ts,live-presence.test.ts,live-presence.browser.test.ts}` and this log file (zero edits to `apps/web/src/flags/live-presence.ts`, `apps/web/src/shared-world/`, `packages/core`, `apps/collector/`, or `pnpm-lock.yaml`; cold-boot-diet safe; ZERO new top-level HUD pills — `body.children` stays strictly 1 `.aw-live-presence` container):

1. **Seamless `/r/` <-> `/w/` Mode Switch & 1-Click Shared Invite Builder (`coexplore.ts`):**
   - `buildWorldModeToggleUrl` builds safe same-origin `/w/<slug>` <-> `/r/<slug>` URLs preserving world geometry/generator query params (`ends`, `bands`, `gen`, `cylinder`) and camera `#hash`, auto-merging M4 co-exploration flags (`live-presence`, `explorer-avatars`, `shared-edits`, `shared-world-sync`) when entering `/w/`.
   - `buildSharedWorldInviteUrl` produces full copy-ready `https://<origin>/w/<slug>?...` invite links for humans and AI agents.
   - `formatCoExplorerRoster` sorts live remote Humans and AI Agents nearest-first with wrap-safe 3D distances, compass bearings, movement mode labels, and freshness badges.
2. **Co-Explorer Roster Drawer & Controls (`boot.ts`):**
   - Added `Solo /r/` / `Enter /w/` mode toggle (`data-role="mode-toggle"`), expandable `Roster (N)` dropdown (`data-role="roster-drawer"`) inside `.aw-live-presence`, Human vs AI Agent WCAG 2.2 AA badges, live `AI Hidden` filtering, 1-click `Copy /w/ Invite Link` (`opts.copyText` -> Clipboard API -> `execCommand('copy')` textarea fallback with `finally` cleanup & `aria-live="polite"`), capture-phase `Escape` close, and `clearTimeout` teardown in `stop()`.
   - Preserved `#5106`-clean CSS, added responsive `:where(body:has(...))` top-right yields on narrow viewports (`<= 980px`), matched exact selector specificity inside `@media (forced-colors: active)`, and added `max-height: calc(100vh - 180px)` drawer bounds.
3. **Node & Real Chromium `1440×900` Tests (`live-presence.test.ts`, `live-presence.browser.test.ts`):**
   - Verified `/r/` <-> `/w/` URL building, roster sorting, WCAG 2.2 AA contrast (`>= 4.5:1`), `0 px` bounding-box overlap against `.aw-oneill-pill` and `.aw-p-audio-captions` at `1440×900`, `AI Hidden` live filtering, `Copy /w/ Invite Link`, `Escape` close, and clean `stop()` teardown.

## Verification
- `biome check apps/web/src/live-presence/`: **PASS (0 issues)**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `@arcward/web` Node Vitest (`live-presence`, `flags`, `bundle-diet`): **PASS**
- `@arcward/web` real Chromium (`--project chromium-isolated src/live-presence/live-presence.browser.test.ts`, `1440×900`): **PASS**
- `vite build apps/web`: **PASS**
