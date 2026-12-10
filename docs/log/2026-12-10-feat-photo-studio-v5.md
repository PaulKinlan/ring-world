# 2026-12-10 — Photo Studio v5: Live M3/M5/M6 Postcard Context Stamps, Option B 3L+3W Badge, 24+ Generators & Hygiene Parity

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-photo-studio-v5`
**Owned files:** `apps/web/src/photo-studio/**`, `docs/log/2026-12-10-feat-photo-studio-v5.md`

## What changed

1. **Pure M3/M5/M6 Context Stamps & Option B Strip Badge Engine (`apps/web/src/photo-studio/context-stamps.ts`):**
   - Added pure zero-DOM parsers (`parsePhotoStudioContextEvent`), deterministic ordered state reducer (`applyPhotoStudioContextUpdate`), `30 s` transient wildlife call TTL pruner (`PHOTO_STUDIO_FAUNA_TTL_MS = 30_000`), and Option B `3L+3W` Land/Glass strip badge resolver (`resolveOptionBStripBadge`, normalizing both even `bands: 6` and odd `bands: 3` specs).
   - Supports three passive live world events:
     - `arcward:building-enclosure` (`Hearth Shelter` / `Sheltered`, clears when leaving shelter)
     - `arcward:fauna-call` (`Fauna: <Species>`, `30 s` TTL expiry)
     - `arcward:craft-flight-envelope` (`Orbital Handoff`, `RCS Exosphere`, `Aero/RCS Blend`, `Over Glass Bay`, `Axis Ceiling`, clears on normal `aero-lift`)
2. **Postcard Stamp & Shot-Card Metadata (`apps/web/src/photo-studio/model.ts`):**
   - Extended `PostcardStampMeta` with `stripKind` (`'land' | 'window' | 'continuous' | null`) and `contextBadges`, forwarding active badges cleanly into `captionLine` and `formatShotMetadataCard` (`Context: ...` line before `Link:`) while preserving bit-exact output when no context events are active.
   - Preserved dynamic `>= 24` live `listWorldGenerators()` label resolution (including `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`) and synthetic `'unregistered-future-biome-v9'` fallback.
   - Hardened `shouldIgnorePhotoStudioHotkey` with `doc.body?.classList?.contains('aw-clean')` and defensive `try/catch`.
3. **Passive Event Wiring, Ring-Swap Reset & A11y/Clean-View Hygiene (`apps/web/src/photo-studio/boot.ts`):**
   - Added passive `doc` + `win` listeners deduplicated with `WeakSet<Event>` (`doc -> win` bubbling counted once), injectable `opts.nowMs?: () => number` clock seam (default `Date.now()`, zero raw `performance.now()`), and `getContextBadges()` on `PhotoStudioController`.
   - Rendered a compact conditional `.aw-ps-context-bar` (`hidden` when no Option B badge or active chips) strictly inside existing `.aw-ps-panel` (zero new floating HUD pills) using pre-allocated `.aw-ps-context-tag` spans with WCAG 2.2 AA contrast `>= 4.5:1`.
   - Subscribed to `app.onRingChange` to clear stale context badges and refresh the Option B strip badge & stamp preview immediately on world swap; detached all listeners cleanly in idempotent `stop()`.
   - Added `body.aw-clean` Clean View hide rules & `isPhotoStudioCleanViewActive` check, allowed plain `KeyH` to bubble through `.aw-ps-dock`, and upgraded `@media (forced-colors: active)` with `:hover:not(:disabled)`, `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`), `[aria-pressed="true"]:focus-visible` (`Highlight`/`HighlightText`), `.aw-ps-context-tag`, and `color: inherit` inner labels with zero `!important`.
4. **Tests (`photo-studio.test.ts`, `photo-studio.browser.test.ts`):**
   - Added deterministic Node unit tests and real Chromium `1440×900` tests verifying `>= 24` live generators, Option B `bands: 6` & `bands: 3` Land/Glass badges, bubbling M3/M5/M6 context stamps + `30 s` fauna TTL + WCAG 2.2 AA contrast, shot-card `Context:` export, `onRingChange` reset, `body.aw-clean` hide, plain `KeyH` bubble, forced-colors CSS parity, and full `stop()` detach.

## Verification

- `pnpm exec biome check apps/web/src/photo-studio/` — 0 errors / 0 warnings.
- `node tools/check/src/cli.ts` — 17/17 repo checks PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/photo-studio/photo-studio.test.ts src/skeleton/bundle-diet.test.ts` — PASS.
- `pnpm --filter @arcward/web build` — PASS.
- Real Chromium `1440×900` `src/photo-studio/photo-studio.browser.test.ts` — handed off to `@verifier-3` for independent pre-verification.
