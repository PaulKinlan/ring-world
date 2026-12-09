# 2026-12-09 — Fix #2031: Web Arch Sightlines Narrow-Viewport, Overflow, Clean View & Teardown Guards

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Issue:** #2031
- **Branch:** `antigravity/fix-2031-web-arch-sightlines-guards`

## Summary of Changes

Strictly scoped to `apps/web/src/arch-sightlines/{math.ts,overlay.ts,boot.ts,math.test.ts,overlay.browser.test.ts}`:

1. **`apps/web/src/arch-sightlines/math.ts`**
   - Guarded `ringFractionOfPos()` against nullish/non-finite coordinates and extreme `pos.ts0` (`1e308`) float64 overflow via safe tile-count modulo wrapping on large coordinates (preserving exact fast path on normal coordinates).
   - Guarded `wrapSignedAngle()` against non-finite angles (`-> 0`, preventing `'NaN° antispin'`), and guarded `archLocalVector()`, `projectDirection()`, `shadowStarContactOffsetRad()`, `nearestShadowPlateIndex()`, `intersectArchCenterRay()`, `computeShadowEclipseStatus()`, `collectShadowEdgesOnArch()`, `describeArchLight()`, and `resolveLabelOffsetY()` against non-finite inputs and degenerate ring dimensions.
   - Extended `shouldIgnoreToggleEvent(ev, doc?)` (backwards-compatible optional 2nd param) to guard nullish events, check `doc?.activeElement` + text-node ancestors, and suppress `KeyO` during Clean View (`.aw-clean` / `.aw-ui[hidden]`).
2. **`apps/web/src/arch-sightlines/overlay.ts`**
   - Clamped `drawRoundedRect()` radius `>= 0` and bottom-center capsule `capW >= 16` so narrow viewports (`cssW < 24`) never pass negative radii to `ctx.arcTo()` (`IndexSizeError` inside the rAF loop).
   - Guarded `renderNow()` against non-finite view fields and degenerate `spec` dimensions, extended `isCleanView()` to honor `documentElement.classList.contains('aw-clean')` and `.aw-ui[hidden]`, passed `doc` to `shouldIgnoreToggleEvent(ev, doc)`, and isolated every cleanup step in `dispose()`.
3. **`apps/web/src/arch-sightlines/boot.ts`**
   - Guarded `offView`, `readView()`, and `onRingChange()` against non-finite `pos`/`look`/`timeS` and missing `u?.spec`/`u.spawn`/`u.address`, isolated `timeForT()`, and made teardown idempotent with isolated `try/catch` cleanup.
4. **Tests**
   - Added Node regression test in `math.test.ts` and Chromium narrow-viewport / non-finite / `.aw-ui[hidden]` test in `overlay.browser.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm exec biome check apps/web/src/arch-sightlines`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/arch-sightlines/math.test.ts`: PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/arch-sightlines/overlay.browser.test.ts`: PASS
