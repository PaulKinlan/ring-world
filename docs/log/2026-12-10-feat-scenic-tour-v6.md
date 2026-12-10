# 2026-12-10 — Scenic Tour v6: 26/26 Live Generator Itineraries, Option B 3L+3W, Clean View & Forced-Colors Hygiene

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-scenic-tour-v6`
**Owned files:** `apps/web/src/scenic-tour/{routes.ts,boot.ts,scenic-tour.test.ts,scenic-tour.browser.test.ts}`, `docs/log/2026-12-10-feat-scenic-tour-v6.md`

## What changed

1. **Full `26/26` Live Generator Curated Itineraries + `27+` Fallback (`routes.ts`):**
   - Promoted `mangrove-deltas-v1` and `obsidian-steppes-v1` into `GENERATOR_TOUR_PROFILES` and added full 5-stop bespoke itineraries for `#3540`'s `bioluminescent-fjords-v1` (`Bioluminescent Fjords & Sea-Glow Tour`) and `redwood-calderas-v1` (`Redwood Calderas & Misty Basin Tour`), bringing `SCENIC_TOUR_CURATED_GENERATORS` to **26/26 (100%)** parity with live `@arcward/worldgen` generators while preserving deterministic fallback for `27+` slugs.
   - Exported `hasCuratedScenicGeneratorProfile(generatorId?)` and verified Option B `3L+3W` normalization (even `6`, odd `3`, and defaulted `oneill-banded-v1` omitted `bands` -> `3` pairs) keeps all 5 stops on Land Strips (`!isScenicPosOnOptionBWindow`) and `h <= 0.85 * R`.
2. **4-Selector Clean View, Isolated `NO_ACTIVE_DOC` Escape & Forced-Colors Separation (`boot.ts`):**
   - Exported `isScenicCleanViewActive` (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`) and added `.aw-ui.aw-clean .aw-st-root` to `SCENIC_TOUR_CSS` (4-selector Clean View parity, zero `!important`).
   - Passed `NO_ACTIVE_DOC` to `isEditableKeyTarget` inside `isAnyEditableTarget` and `isPlayerTakeoverKey` to isolate synthetic keyboard events from ambient `document.activeElement`.
   - Hardened `@media (forced-colors: active)` with `border: 1px solid CanvasText` on containers and `:hover:not(:disabled)` / `[aria-pressed="true"]:hover:not(:disabled)` on buttons so disabled controls keep `GrayText` on hover.

## Verification

- `pnpm exec biome check apps/web/src/scenic-tour/` — 5 files, 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/scenic-tour/scenic-tour.test.ts src/skeleton/bundle-diet.test.ts` — 2/2 files, 12/12 PASS (`1.30 s`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/scenic-tour/scenic-tour.browser.test.ts` — 1/1 file, 2/2 PASS (`29 ms`, `1440×900`, `0 px` overlap against captions/toast/oneill-pill/first-light).
- `pnpm --filter @arcward/web build` — PASS (`2,117` modules, `1.37 s`).
