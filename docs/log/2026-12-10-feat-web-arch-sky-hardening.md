# Session log — Cohesive Arch-Sky Bundle Hardening (`arch-sightlines`, `arch-sunbeams`, PR #114)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-web-arch-sky-hardening`
- **Scope:** Strictly `apps/web/src/arch-sightlines/{math.ts,overlay.ts,boot.ts,math.test.ts}` and `apps/web/src/arch-sunbeams/{rays.ts,render-bridge.ts,boot.ts,sunbeams.test.ts}` + this session log. Zero edits to `packages/core`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## Summary of changes

### 1. `apps/web/src/arch-sightlines/**`
- **`math.ts`:** Exported `isArchCleanViewActive(doc)` covering all 5 Clean View / Photo Mode / HUD-hidden markers (preserving verbatim `.aw-ui.aw-clean` query checks); added IME `keyCode === 229` and full `composedPath()` editable-ancestor walk in `shouldIgnoreToggleEvent`; hardened `ringFractionOfPos` with `!Array.isArray` + `Object.hasOwn` and modular `TILE_BASE_M` arithmetic finite at `ts0 = 1e305` (`-0 -> 0`).
- **`overlay.ts`:** Added `visibilitychange` rAF pause/resume (detaching cleanly on `dispose()`) so hidden tabs do not spin rAF; wired full `isArchCleanViewActive(doc)` check into `isCleanView()`; isolated `ResizeObserver`, `window.addEventListener`, and `requestAnimationFrame` in `try/catch`.
- **`boot.ts`:** Enforced `!Array.isArray` + `Object.hasOwn` on `isFinitePos` and `sim.on('view')` payloads; isolated `app.sim.on` and `app.onRingChange` subscriptions in `try/catch`.
- **`math.test.ts`:** Added v2 regression tests for IME 229, deep `composedPath()` editable targets, `data-aw-photo-mode` Clean View suppression, `ts0 = 1e305` `ringFractionOfPos`, and prototype-polluted / array positions.

### 2. `apps/web/src/arch-sunbeams/**`
- **`rays.ts`:** Exported overflow-safe `wrapArchSunbeamsAbsS(pos, circM)` (finite at `ts0 = 1e305` and `s = 1e308`, normalizing `-0 -> 0`); enforced `!Array.isArray` + `Object.hasOwn` on `spec` and `pos` in `computeArchSunbeamShafts`.
- **`render-bridge.ts`:** Exported `MAX_ARCH_SUNBEAMS_RING_KEY_CHARS = 256` and `isArchSunbeamsPortMessage`; enforced `!Array.isArray` + `Object.hasOwn` across `sanitizeSunbeamShaftItem`, `sanitizeSunbeamLighting`, `isArchSunbeamsPortMessage`, and `onPortMessage`; validated `ringKey` and sanitized `shafts`/`lighting` inside `createArchSunbeamsSender`; isolated `baseHooks` (`onInit`, `onRing`, `onPasses`) and `obs.error`.
- **`boot.ts`:** Exported `ARCH_SUNBEAMS_HUD_CSS` with complete 5-selector Clean View rules, `box-sizing: border-box`, `@media (max-width: 600px)` mobile clamp + `min-height: 36px` touch targets, and `forced-color-adjust: auto` inside `@media (forced-colors: active)` (zero `!important`); upgraded style lifecycle to `WeakMap<Document, number>` ref-counting; walked full `composedPath()` in `shouldIgnoreArchSunbeamsKeyEvent`; added `visibilitychange` rAF pause/resume; isolated `ringKey`, `readCurrentView`, `obs.event`, `onRingChange`, `requestAnimationFrame`, and teardown hooks.
- **`sunbeams.test.ts`:** Added v2 regression tests covering `ts0 = 1e305` / `s = 1e308` wrapping, prototype-polluted shaft/lighting/port payloads, oversized `ringKey` bounds, CSS invariants, deep `composedPath()`, and `data-aw-photo-mode` Clean View suppression.

## Verification
- `./node_modules/.bin/biome check apps/web/src/arch-sightlines apps/web/src/arch-sunbeams`: **9 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/arch-sightlines/ src/arch-sunbeams/ src/skeleton/bundle-diet.test.ts`): **3/3 files, 14/14 PASS**
- Real Chromium (`--project chromium-isolated src/arch-sightlines/overlay.browser.test.ts`): **1/1 file, 3/3 PASS (`36 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,180` modules)**
