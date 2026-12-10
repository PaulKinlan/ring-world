# Session log — Cohesive Sky-Phenomena Bundle Hardening (`rim-aurora`, `starwell-beams`, `subsun-glitter`, Milestone PR #115)

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Date:** 2026-12-10
- **Branch:** `antigravity/feat-web-sky-phenomena-milestone-115-hardening`
- **Scope:** Strictly `apps/web/src/rim-aurora/{activity.ts,boot.ts,render-bridge.ts,aurora.test.ts}`, `apps/web/src/starwell-beams/{shafts.ts,boot.ts,render-bridge.ts,beams.test.ts}`, and `apps/web/src/subsun-glitter/{boot.ts,render-bridge.ts,subsun-glitter.test.ts}` + this session log. Zero edits to `packages/core`, `packages/ui/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## Summary of changes

### 1. `apps/web/src/rim-aurora/**`
- **`activity.ts`:** Exported overflow-safe `wrapRimAuroraAbsS(pos, circM)` (finite at `ts0 = 1e305` and `s = 1e308`, normalizing `-0 -> 0`); enforced `!Array.isArray` + `Object.hasOwn` on `spec` and `pos` in `computeRimAuroraActivity`.
- **`boot.ts`:** Exported `RIM_AURORA_HUD_CSS` with complete 5-selector Clean View rules, `box-sizing: border-box`, `@media (max-width: 600px)` mobile clamp + `min-height: 36px` touch targets, and `forced-color-adjust: auto` inside `@media (forced-colors: active)` (zero `!important`); upgraded style lifecycle to `WeakMap<Document, number>` ref-counting; fixed `onHostKeyDown` to let `Escape` and plain `KeyH` bubble instead of unconditionally calling `e.stopPropagation()`; walked full `composedPath()`; added `visibilitychange` rAF pause/resume; isolated `ringKey`, `readCurrentView`, `obs.event`, `onRingChange`, `requestAnimationFrame`, and teardown hooks.
- **`render-bridge.ts`:** Exported `MAX_RIM_AURORA_RING_KEY_CHARS = 256` and `isRimAuroraPortMessage`; enforced `!Array.isArray` + `Object.hasOwn` across `sanitizeAuroraCurtainItem`, `sanitizeAuroraActivity`, `isRimAuroraPortMessage`, and `onPortMessage`; validated `ringKey` and sanitized curtains/activity inside `createRimAuroraSender`; isolated `baseHooks` and `obs.error`.
- **`aurora.test.ts`:** Added regression tests covering `ts0 = 1e305` / `s = 1e308` wrap, prototype-polluted curtain/activity/port payloads, oversized `ringKey` rejection, CSS invariants, and deep `composedPath()`.

### 2. `apps/web/src/starwell-beams/**`
- **`shafts.ts`:** Fixed real `RangeError: The number Infinity cannot be converted to a BigInt` crash at `ts0 = 1e305` by exporting overflow-safe `wrapStarwellBeamsAbsS(pos, circM)` and clamping `viewPos.u` with `!Array.isArray` + `Object.hasOwn` guards; guarded non-finite `slot` in `seedHash01`.
- **`boot.ts`:** Completed all 5 Clean View selectors in `STARWELL_BEAMS_CSS` (preserving all top-center `:has(...)` yield rules verbatim), added `box-sizing: border-box`, `@media (max-width: 600px)` clamp + `min-height: 36px` touch targets, and `forced-color-adjust: auto` inside `forced-colors` (zero `!important`); upgraded style lifecycle to `WeakMap<Document, number>` ref-counting; fixed missing `if (stopped) return;` guards in `setVisible`/`toggleVisible`; walked full `composedPath()`; isolated `matchMedia`, `readCurrentView`, `onRingChange`, `requestAnimationFrame`, and teardown hooks.
- **`render-bridge.ts`:** Exported `MAX_STARWELL_BEAMS_RING_KEY_CHARS = 256`, `sanitizeStarwellBeam`, and `isStarwellPortMessage`; enforced `!Array.isArray` + `Object.hasOwn` across beam/port/message guards; sanitized `ringKey` and beams in `createStarwellBeamsSender`; isolated `baseHooks` and `obs.error`.
- **`beams.test.ts`:** Added regression tests for `computeStarwellBeamField` at `ts0 = 1e305`, prototype-polluted beam/port payloads, oversized `ringKey`, CSS invariants, and post-`stop()` no-op safety.

### 3. `apps/web/src/subsun-glitter/**`
- **`boot.ts`:** Guarded nullish/array `opts` and `setSubsunState` array patches; enforced `Object.hasOwn` on `detail`/`patch` fields; chained `.catch(() => {})` on `Promise.resolve(app.started)` to prevent unhandled rejections; isolated listener/ring/sender teardown hooks.
- **`render-bridge.ts`:** Exported `MAX_SUBSUN_GLITTER_RING_KEY_CHARS = 256` and `isSubsunGlitterPortMessage`; enforced `!Array.isArray` + `Object.hasOwn` across `sanitizeSubsunGlitterConfig`, `isSubsunGlitterPortMessage`, and `onPortMessage`; isolated `baseHooks` and `obs.error`.
- **`subsun-glitter.test.ts` (new):** Added dedicated 3-test unit suite closing a real test gap (own-property/array guards, MessagePort bridge & ring-swap isolation, throwing `baseHooks`, rejected `app.started`, and idempotent `stop()`).

## Verification
- `./node_modules/.bin/biome check apps/web/src/rim-aurora apps/web/src/starwell-beams apps/web/src/subsun-glitter`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/rim-aurora/ src/starwell-beams/ src/subsun-glitter/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 14/14 PASS**
- Real Chromium (`--project chromium-isolated src/starwell-beams/starwell-beams.browser.test.ts`): **1/1 file, 1/1 PASS (`10 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,185` modules)**
