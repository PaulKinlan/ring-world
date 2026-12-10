# 2026-12-10 — M3 Living Ecology & Seasonal Migration Bridge v3

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-ecology-bridge-v3`
**Owned files:** `apps/web/src/ecology/{flavor.ts,migration-bridge.ts,boot.ts,migration-bridge.test.ts,boot.test.ts,boot.browser.test.ts}`, `docs/log/2026-12-10-feat-ecology-bridge-v3.md`

## What changed

1. **O'Neill Option B `3L+3W` Multi-Tile Strip Classification & 26-Generator Seasonal Migration Flavor (`flavor.ts`, `migration-bridge.ts`, `boot.ts`):**
   - Added pure zero-DOM `classifyEcologyOptionBStrip` / `classifyEcologyOptionBStripAtNorm` normalizing even `bands: 6`, odd `bands: 3`, and defaulted `oneill-banded-v1` (omitted `bands`) -> `3` pairs (`Land Strip N/3` vs `Glass Window Bay N/3`, `Full-Hull Cylinder` on Option A, `Open Ring` on open Ringworlds) using overflow-safe multi-tile `ts0 * TILE_BASE_M + s` + `floorMod`.
   - Added curated `ECOLOGY_GENERATOR_FLAVORS` across all 26 generators (`24` live + `bioluminescent-fjords-v1` & `redwood-calderas-v1`, including `sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`) + deterministic title-cased slug fallback for `27+` future generators (`resolveEcologyMigrationFlavor`).
   - Preserved 100% of live `window` `arcward:ecology` `EcologyHudSnapshot` fields while adding strictly additive `stripLabel`, `stripKind`, and `biomeFlavor`, surfacing `Habitat` row inside the existing `.aw-eco-pill` (zero new floating pills) and exposing `getStripInfo()` / `getBiomeFlavor()`.
2. **4-Selector Clean View, Capture-Phase Escape (`NO_ACTIVE_DOC`), Ref-Counted Style & Forced-Colors Parity (`boot.ts`):**
   - Exported `ECOLOGY_HUD_CSS` with zero `!important`, 4-selector Clean View (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `body:has(.aw-ui.aw-clean)`), complete `@media (forced-colors: active)` (`forced-color-adjust: auto`, `Canvas`/`CanvasText` pill, `color: inherit` labels, `ButtonFace`/`ButtonText`/`Highlight`/`GrayText` `:hover:not(:disabled)`/`:focus-visible`/`:disabled` with `opacity: 1`), and `WeakMap`-ref-counted `<style id="aw-ecology-hud-style">` cleaned up on `stop()`.
   - Upgraded `shouldIgnoreEcologyHotkey` and added capture-phase `shouldCloseEcologyOnEscape` with `body.aw-clean`, IME `keyCode === 229`, isolated `isEditableKeyTarget(..., NO_ACTIVE_DOC)`, and foreign modal guards.
3. **Tests (`migration-bridge.test.ts`, `boot.test.ts`, `boot.browser.test.ts`):**
   - Replaced fixed `setTimeout(r, 20)` in `boot.browser.test.ts` with `vi.waitFor(..., { timeout: 3000 })`, added `await page.viewport(1440, 900)`, and verified Option B strips, 26+ generator flavors, Clean View, capture-phase Escape, and ref-counted `<style>` teardown.

## Verification

- `pnpm exec biome check apps/web/src/ecology/` — 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/ecology/migration-bridge.test.ts src/ecology/boot.test.ts src/ecology/render-bridge.test.ts src/skeleton/bundle-diet.test.ts` — PASS.
- `pnpm --filter @arcward/web build` — PASS.
- Real Chromium `1440×900` `src/ecology/boot.browser.test.ts` — handed off to `@verifier-3` for independent pre-verification.
