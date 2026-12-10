# Session Log: Web Contextual HUD v2 — WCAG Forced-Colors `auto`/ButtonFace Fix, 5-Selector Clean View, Ref-Counted Styles & Prototype-Safe Sim Isolation

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-contextual-hud-v2-clean-forced-colors-isolation`
- **Scope:** `apps/web/src/contextual-hud/{rules.ts,boot.ts,boot.test.ts}`

## Summary of Changes

1. **Nullish/Clean-View Hardening (`apps/web/src/contextual-hud/rules.ts`):**
   - Exported `isContextualHudCleanViewActive()` covering `html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, and `.aw-clean`.
   - Guarded `isAirborneOrGliding`, `isSubterraneanEnclosure`, `isActiveWeatherOrStorm`, `evaluateContextualHud`, and `shouldToggleContextualHudPeek` against nullish/array inputs and non-array `e.composedPath()` returns.

2. **WCAG Forced-Colors Fix, Ref-Counted Styles, Mobile Tap Targets & Prototype-Safe Sim Listeners (`apps/web/src/contextual-hud/boot.ts`):**
   - Fixed `.aw-chud-peek-pill` under `@media (forced-colors: active)` by replacing `forced-color-adjust: none;` with `forced-color-adjust: auto;` + `ButtonFace`/`ButtonText` + `:focus-visible { outline: 2px solid Highlight; border-color: Highlight; }`.
   - Completed all 5 Clean View CSS selectors (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, `.aw-clean`, `body:has(.aw-ui.aw-clean)`), added `box-sizing: border-box`, `max-width: calc(100vw - 24px)`, `overflow-wrap: anywhere`, and `@media (max-width: 600px) { .aw-chud-peek-pill { min-height: 36px; } }`.
   - Replaced single-owner `ownsStyleEl` with a `WeakMap<Document, number>` ref-counted `acquireStyle`/`releaseStyle` lifecycle so stopping one instance never strips styles from another live instance.
   - Enforced `!Array.isArray` + `Object.hasOwn` on `sim.on('view')` (`mode`) and `sim.on('craft')` (`tier`) messages, validated `next?.mode` on `onRingChange`, guarded nullish/array `opts`, and isolated `readCurrentView`, `sim.on`, `onRingChange`, `obs.event`, and every teardown call in `stop()` inside `try/catch`.

3. **Regression Tests (`apps/web/src/contextual-hud/boot.test.ts`):**
   - Added tests verifying `forced-color-adjust: auto` / `ButtonFace` (and zero `forced-color-adjust: none`), 5-selector Clean View, `body.aw-clean`/`.aw-clean` hotkey suppression, nullish state guards, multi-instance ref-counted style lifecycle, and prototype-inherited `sim` payload rejection.

## Verification

- `./node_modules/.bin/biome check apps/web/src/contextual-hud`: **3 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/contextual-hud/ src/skeleton/bundle-diet.test.ts`): **2/2 files, 15/15 PASS (`1.34 s`)**
- `./node_modules/.bin/vite build apps/web`: **PASS**
