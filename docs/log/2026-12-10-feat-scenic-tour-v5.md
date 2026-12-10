# 2026-12-10 — Scenic Tour v5 (`?flags=scenic-tour`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-scenic-tour-v5`
- **Scope:** Strictly inside `apps/web/src/scenic-tour/**` (`routes.ts`, `boot.ts`, `scenic-tour.test.ts`, `scenic-tour.browser.test.ts`) + this log. Zero edits to `apps/web/src/flags/scenic-tour.ts`, `packages/core`, or `pnpm-lock.yaml`; zero new floating HUD pills; cold-boot-diet safe.

## What Changed
1. **Curated 5-Stop Itineraries for All Newest Pluggable Generators (`routes.ts`):**
   - Added 5 tailored 5-stop itineraries (`glacial-lagoons-v1`, `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`) alongside `badlands-hoodoos-v1`, bringing `SCENIC_TOUR_CURATED_GENERATORS` to **24 curated profiles** with deterministic fallback for `24+` generators and `listWorldGenerators().length >= 22` pinned.
2. **O'Neill Option B Even `6`/Odd `3` (`3L+3W`) Land-Strip & `<= 0.85 * R` Ceiling Hardening (`routes.ts`):**
   - Exported `normalizeOptionBBandPairs(spec)` (normalizing even `6`, odd `3`, and defaulted `oneill-banded-v1` -> `3L+3W`) and `isScenicPosOnOptionBWindow(spec, pos)`.
   - Wired `normalizeOptionBBandPairs(spec)` into `classifyScenicWorldKind` & `buildOneillRoute` and hardened `clampCylinderH` strictly to `<= 0.85 * R` across all 3 altitude profiles (`ridge-skim`, `vista-cruise`, `high-panorama`).
3. **Clean View, Modal/IME Keyboard Guards & Forced-Colors Parity (`boot.ts`):**
   - Expanded `isCleanViewActive(doc)` and `SCENIC_TOUR_CSS` to cover `html.aw-clean` and `body.aw-clean` in addition to `body:has(.aw-ui.aw-clean)`.
   - Hardened `shouldToggleScenicTourKey`, `isPlayerTakeoverKey`, and capture-phase `Escape` against `defaultPrevented`, IME `keyCode === 229`, modifier keys, `composedPath()`/`activeElement`/ARIA editable roles, `[aria-modal="true"]:not([hidden])`, and Clean View.
   - Added `@media (forced-colors: active)` `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`), `[aria-pressed="true"]:focus-visible` (`Highlight`/`HighlightText`), and `.aw-st-label { color: inherit; }`.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm exec biome check apps/web/src/scenic-tour/`: **5 files, 0 issues**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/scenic-tour/scenic-tour.test.ts`, `src/skeleton/bundle-diet.test.ts`): **2/2 files, 10/10 PASS**
- `pnpm --filter @arcward/web build`: **PASS**
