# 2026-12-10 — Flag Hub v3: Live M3/M4/M6 Render Flag Bundles, Clean View, Isolated Escape & Forced-Colors Parity

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-flag-hub-v3`
**Owned files:** `apps/web/src/flag-hub/{presets.ts,boot.ts,search.ts,catalog.test.ts,boot.test.ts,flag-hub-v2.browser.test.ts}`, `docs/log/2026-12-10-feat-flag-hub-v3.md`

## What changed

1. **Live M3/M4/M6 Render Flag Presets & Catalog Entries (`presets.ts`):**
   - Wired all 7 newly live render flags into the curated M3–M6 Milestone Showcase Bundles:
     - `m3-living-ring-showcase`: added `'migration-flocks'` and `'cloud-glories'` (`#3562`).
     - `m4-shared-transit-showcase`: added `'orbital-relays'` (`#3562`) and `'physical-artifacts'` (`#3425`).
     - `m6-beyond-ring-showcase`: added `'builders-gate'`, `'rim-launch-plumes'` (`#3400`), and `'rim-wall-plumes'` (`#3562`).
   - Added milestone-tagged catalog entries & curated descriptions for all 7 flags (`m3-living-ring`, `m4-transit-lore-building`, `m6-beyond-ring`) and updated `'oneill-habitat'` summary to `24+-generator`.
2. **4-Selector Clean View, Isolated `NO_ACTIVE_DOC` Escape & Forced-Colors Parity (`boot.ts`, `search.ts`):**
   - Added `isFlagHubCleanViewActive` (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`) and isolated `isEditableTargetIsolated(ev, doc, ownDialog)` using `NO_ACTIVE_DOC` so background inputs outside `dialog.aw-flaghub-dialog` never block Escape dismissal while inputs inside the modal remain respected.
   - Added 4-selector Clean View hide rules for `dialog.aw-flaghub-dialog` (zero `!important`) and upgraded `@media (forced-colors: active)` with `forced-color-adjust: auto`, `:hover:not(:disabled)` (`Highlight`), and `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`).
3. **Tests (`catalog.test.ts`, `boot.test.ts`, `flag-hub-v2.browser.test.ts`):**
   - Verified all 7 newly live flags in `allFlags()`, milestone bundles, and live search filtering; added `body.aw-clean`, `NO_ACTIVE_DOC` background-input Escape, and forced-colors assertions in both Node and real Chromium `1440×900`.

## Verification

- `pnpm exec biome check apps/web/src/flag-hub/` — 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/flag-hub/catalog.test.ts src/flag-hub/boot.test.ts src/flag-hub/url.test.ts src/skeleton/bundle-diet.test.ts` — PASS.
- `pnpm --filter @arcward/web build` — PASS.
- Real Chromium `1440×900` `src/flag-hub/flag-hub-v2.browser.test.ts` — handed off to `@verifier-3` for independent pre-verification.
