# 2026-12-10 — World Markings / Drawing UX Polish v4 (`feat-world-markings-v4-draw-ux`)

**Agent:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
**Branch:** `antigravity/feat-world-markings-v4-draw-ux`

## Summary

Upgraded `apps/web/src/world-markings/` to make first-time bare-`/` drawing effortless and self-explanatory (pairing directly with Paul's Item #7 bare-`/` `Draw` launcher `#3702`, strictly inside `apps/web/src/world-markings/**` with zero `packages/ui/` or `packages/core` edits):

1. **Inline "How to Draw" Guide & Biome Quick-Pick (`wayfinding.ts`, `boot.ts`):**
   - Seeds an immediate actionable status hint on ring load (`formatMarkingsInitialDrawHint`) so first-time players see how to aim (< 8 m), Stamp, Undo (`Ctrl+Z`), and Exit (`Esc`).
   - Injects a pure-DOM `.aw-markings-draw-guide` strip inside `dialog.aw-markings-dialog` (zero floating corner pills, removed cleanly in `stop()`) featuring live 1-line biome/surface draw instructions (`formatMarkingsDrawGuide`), live O'Neill Option B strip badge (`Land Strip` vs `Glass Window`), a 1-click **`Try <Pigment> <Stamp>`** button targeting real live `[data-stamp-id]` & `[data-pigment-id]` buttons, and a live **`Undo Last`** button.
2. **Session Undo Stack & Guarded `Ctrl+Z` / `Cmd+Z` (`wayfinding.ts`, `boot.ts`):**
   - Added `undoLast(): boolean` on `WorldMarkingsController` + bounded 64-item session stamp stack (`recentStampIds`, cleared on ring change and `stop()`) + guarded `shouldUndoLastMarking` (`Ctrl+Z` / `Cmd+Z`, ignoring `shiftKey`, `altKey`, `repeat`, IME `229`, editable inputs, Clean View, and unrelated open modals).
   - Added `e.stopPropagation?.()` to capture-phase `onCaptureEscape`.
3. **Prototype-Safe `26/26` Curated Coverage & Mobile/A11y Hygiene (`wayfinding.ts`):**
   - Added `MARKINGS_CURATED_GENERATORS` (`26/26` live generators pinned via `listWorldGenerators()`), `hasCuratedMarkingsBiomeFlavor`, and `Object.hasOwn` prototype-safe lookup + deterministic `27+` fallback.
   - Upgraded `WORLD_MARKINGS_HYGIENE_CSS` with mobile `390×844` on-screen dialog clamp, all 6 `#3053`/`#3088` progressive `max-height` HUD-yield tiers, `@media (prefers-reduced-motion: reduce)`, and full `@media (forced-colors: active)` `:hover` / `[aria-pressed="true"]` / `:disabled` parity (zero `!important`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `biome check apps/web/src/world-markings/`: **0 issues**
- `tsc --noEmit` (`apps/web/tsconfig.json`, `apps/web/tsconfig.node.json`): **0 errors**
- `@arcward/web` Node Vitest (`src/world-markings/` + `src/skeleton/bundle-diet.test.ts`): **4/4 files, ALL PASS**
- `@arcward/web` real Chromium (`src/world-markings/wayfinding.browser.test.ts` at `1440×900` + `390×844`): **1/1 PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS**
