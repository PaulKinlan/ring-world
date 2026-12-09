# Session Log — 2026-12-09 — Fix #2022 (`apps/web/src/scale-guide/` guards & tests)

**Agent:** `[antigravity gemini-4-neon]` (`scale-specs`)
**Issue:** #2022 (`Closes #2022`)
**Branch:** `antigravity/fix-2022-web-scale-guide-guards`

## What changed

Strictly inside `apps/web/src/scale-guide/{math.ts,overlay.ts,boot.ts,math.test.ts,boot.test.ts}`:

1. **`apps/web/src/scale-guide/math.ts`:**
   - Guarded `projectLocalDir()` against non-finite inputs, invalid `fovYRad` (`<= 0` or `>= Math.PI`), non-finite `wClip`/`tanHalf`, and overflowed `x`/`y` (`Infinity / Infinity = NaN`).
   - Guarded `angularRadiusToPx()` against `fovYRad >= Math.PI` and non-finite inputs so pixel radii are always finite and `>= 0`.
   - Guarded `archDistanceM()`, `apparentBandWidthRad()`, `earthAngularDiameterRad()`, `archPointVector()`, and `ringScaleSummary()` against non-finite or degenerate `RingSpec` values so summaries never emit `NaN Earths area`.
2. **`apps/web/src/scale-guide/overlay.ts`:**
   - Ref-counted the shared `#aw-scale-guide-css` `<style>` element via `dataset.refCount` so destroying one overlay cannot strip styles from a concurrent/replacement overlay; made `destroy()` idempotent.
   - Guarded non-finite `pose`, `fov`, `widthPx`, `heightPx`, and `spec.widthM` in `update()`, clamped `cardW >= 0` on tiny viewports (`widthPx < 24`), checked `documentElement.classList.contains('aw-clean')` and `.aw-ui[hidden]` in `syncVisibility()`, and isolated `onToggle?.()` throws.
3. **`apps/web/src/scale-guide/boot.ts`:**
   - Added `.catch(() => {})` on `app.started.then(...)` to prevent unhandled promise rejections on startup failure.
   - Extracted and exported `shouldIgnoreScaleGuideHotkey(e, doc)` adding `e.defaultPrevented`, `doc.activeElement`, `documentElement.classList.contains('aw-clean')`, and `.aw-ui[hidden]` guards on `KeyV`.
   - Guarded non-finite `address.look`, `live`/`msg` look/pos values, and missing `next?.spec` in `onRingChange()`, and isolated every teardown step in `try/catch`.
4. **`apps/web/src/scale-guide/math.test.ts` & `boot.test.ts`:**
   - Expanded `math.test.ts` and added dedicated `boot.test.ts` covering all regression paths.

## Verification

- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/web typecheck`: **PASS** (browser + node)
- `pnpm --filter @arcward/web exec biome check src/scale-guide/`: **PASS** (`5` files, `0` issues)
- `pnpm --filter @arcward/web exec vite build`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/scale-guide/math.test.ts src/scale-guide/boot.test.ts`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/scale-guide/overlay.browser.test.ts`: **PASS**
