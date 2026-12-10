# 2026-12-10 — Scale Guide v3 Hardening (`apps/web/src/scale-guide/**`, Milestone `#140`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-scale-guide-v3-raf-visibility-overflow-hotkey-mobile`
- **Scope:** `apps/web/src/scale-guide/{math.ts,overlay.ts,boot.ts,math.test.ts,boot.test.ts,overlay.browser.test.ts}` + this log.

## Bugs Fixed & Hardening
1. **Pause/resume rAF loop on hidden toggle & tab `visibilitychange` (`boot.ts`):**
   - Eliminated 60 Hz idle rAF CPU burn when the Scale Guide overlay is toggled off (`V`) or when the browser tab is backgrounded (`document.hidden === true`), resuming cleanly on toggle-on or `visibilitychange` and detaching the listener idempotently on dispose.
2. **Float64 overflow & label sanitization (`math.ts`):**
   - Guarded `archDistanceM(1e308, Math.PI)` and `archPointVector(1e308, ...)` against `Infinity`/`-0`.
   - Factored division `(safeCircumferenceM / EARTH_SURFACE_AREA_M2) * safeWidthM * habitableLandFraction` in `ringScaleSummary` to avoid intermediate `C * W` overflow on huge finite dimensions, and rejected null/array specs cleanly.
   - Exported `MAX_SCALE_GUIDE_LABEL_CHARS = 64` and zero-regex C0/DEL/C1 `sanitizeScaleGuideLabel`, wired into `formatScaleGuideGeneratorLabel`.
3. **Overlay narrow-viewport clamp, `.aw-clean` parity & mobile touch targets (`overlay.ts`):**
   - Clamped SVG pill widths `pillW` to `Math.max(80, widthPx - 24)` so narrow mobile viewports never push pill X coordinates off-screen.
   - Added `.aw-clean` fallback in `syncVisibility()` and upgraded `@media (max-width: 600px)` to `100dvw` + `min-height: 36px` touch targets (zero `!important`).
4. **Hotkey & runtime callback isolation (`boot.ts`):**
   - Added ARIA roles (`textbox`, `searchbox`, `combobox`, `spinbutton`), `getAttribute('contenteditable')`, and `closest('[contenteditable]:not([contenteditable="false"])')` to `isEditableTarget`.
   - Wrapped `e.composedPath()` in `try/catch` and walked the full path (not just `[0]`); isolated `win.location?.search`, `obs.event`, `app.sim.on`, `app.onRingChange`, `addEventListener`, and `requestAnimationFrame` in `try/catch`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/scale-guide/`: **6 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/scale-guide/ src/skeleton/bundle-diet.test.ts`): **3/3 files, 13/13 PASS (`1.52 s`)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/scale-guide/overlay.browser.test.ts`): **1/1 file, 3/3 PASS (`29 ms`)**
- `vite build` (`apps/web`): **PASS (`2,180` modules, `1.53 s`)**
