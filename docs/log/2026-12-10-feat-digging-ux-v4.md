# 2026-12-10 — Voxel Digging UX v4: Inline Onboarding Hint, 26/26 Live Generator Strata, Option B Guard & Mobile/A11y Hygiene

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-digging-ux-v4`
**Owned files:** `apps/web/src/digging/{excavation-bridge.ts,boot.ts,excavation-bridge.test.ts,digging.browser.test.ts}`, `docs/log/2026-12-10-feat-digging-ux-v4.md`

## What changed

1. **Inline 1-Line "How to Dig" Onboarding Hint (`boot.ts`, `excavation-bridge.ts`):**
   - Added `DIG_HOW_TO_HINT` (`Aim at ground & press Q (or Apply) to carve · switch Dig/Fill/Flatten/Smooth · -/+ size · Undo · Esc closes`) mounted inside `.aw-digging-hud` (`[data-dig-hint="true"]`) with zero extra floating pills so first-time bare-`/` `Dig` visitors immediately know how to excavate, switch tools, resize, undo, and exit.
2. **Full `26/26` Curated Generator Strata + `27+` Fallback & Option B Precision (`excavation-bridge.ts`):**
   - Added bespoke geology/salvage strata profiles for `#3540`'s `bioluminescent-fjords-v1` (`Glacial Gneiss & Phosphor Silt`) and `redwood-calderas-v1` (`Redwood Humus & Caldera Tuff`), completing **26/26 (100% live parity)** in `DIG_STRATA_GENERATORS` + exported `hasCuratedWebDigStrataProfile()`.
   - Refined `resolveWebDigOptionBBandPairs` so omitted `bands` on `oneill-banded-v1` normalizes to `3` pairs (`3L+3W`) while explicit `bands: 1` stays Option A (`0` pairs).
3. **4-Selector Clean View, Isolated `NO_ACTIVE_DOC` Escape, `.aw-area` Static Flex-Stacking (`#5503`), Mobile `390×844` Clamp & Forced-Colors Hygiene (`boot.ts`, `excavation-bridge.ts`):**
   - Added `.aw-area .aw-digging-hud { position: static; left: auto; right: auto; bottom: auto; pointer-events: auto; width: 100%; max-width: min(300px, calc(100vw - 24px)); }` so `.aw-digging-hud` stacks naturally inside `.aw-area.aw-bottom-left` with `0 px` overlap against `[data-panel="time"]` and `[data-panel="mode"]` on bare `/` (`#5503` live Chrome QA catch).
   - Added `.aw-ui.aw-clean .aw-digging-hud` (all 4 Clean View selectors, zero `!important`), responsive `@media (max-width: 600px)` clamp keeping `.aw-digging-hud` strictly on-screen at `390×844`, `forced-color-adjust: auto` across containers & buttons in `@media (forced-colors: active)`, and `NO_ACTIVE_DOC`-isolated `isEditableKeyTarget` inside `shouldCloseDiggingOnEscape`.

## Verification

- `pnpm exec biome check apps/web/src/digging/` — 8 files, 0 issues.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/digging/excavation-bridge.test.ts src/digging/boot.test.ts src/digging/render-bridge.test.ts src/skeleton/bundle-diet.test.ts` — 4/4 files, 16/16 PASS (`1.10 s`; `evaluateWebDigSalvageYield = 0.202 us/call`, `digAtView + fillPaddedChunk = 0.197 ms`, `syncChunks = 0.0124 ms`).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/digging/digging.browser.test.ts` — 1/1 file, 1/1 PASS (`91 ms`, desktop `1440×900` & mobile `390×844` `.aw-area.aw-bottom-left` static flex-stacking `0 px` overlap vs `[data-panel="time"]` & `[data-panel="mode"]` + standalone on-screen bounds + inline `[data-dig-hint="true"]`).
- `pnpm --filter @arcward/web build` — PASS (`2,124` modules, `1.32 s`).
