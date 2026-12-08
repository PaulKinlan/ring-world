# Fix `#685`: UI Atlas, Waypoints, Discovery Toast & Onboarding Panel Guards

- **Agent / Model:** Antigravity (`gemini-4-neon`, swarm worker `contracts`)
- **Date:** 2026-12-08
- **Issue:** `#685` (`found`, `bug`, `size-S`)
- **Branch:** `antigravity/fix-685-ui-atlas-waypoints-onboarding`

## What changed

Proactive audit and hardening of the M1.6 explore and onboarding UI panels (`packages/ui/src/panels/{atlas,waypoints,discovery-toast,controls-hint,telemetry-notice}/**`, strictly disjoint from open UI PR `#642`):

1. **Atlas (`packages/ui/src/panels/atlas/{helpers,virtual,panel}.ts`)**
   - Added `safeFeatureRefKey(ref)` in `helpers.ts` delegating to `featureRefKey(ref)` for safe-integer fields and falling back to `${ref.i}/${ref.j}/${ref.id}` without throwing `RangeError` on malformed refs.
   - Hardened `visibleRange` against non-finite `total`, `rowHeight`, `scrollTop`, `viewportHeight`, and `overscan`, flooring `total` before sizing.
   - Hardened `sortNewestFirst` via `finiteAtMs` (`-Infinity` for non-finite `atMs`) so `NaN` timestamps never bypass the monotonicity fast-path or break comparator transitivity.
   - Guarded `formatCount` against injecting commas into scientific-notation strings (`>= 1e21`).
   - Added `destroyed` lifecycle guards in `atlas/panel.ts` (`render`, `setOpen`, `onDocKeyDown`, `onWinResize`, `padWatch`), removed `el` `keydown` and passive `win` `resize` listeners on `destroy()`, invalidated cached viewport height on window resize, and prevented the global `Tab` shortcut from toggling the atlas while an open `<dialog>` is active.
2. **Waypoints (`packages/ui/src/panels/waypoints/{project,panel}.ts`)**
   - Hardened `ringCircumferenceM` to return `0` for non-finite or non-positive `radiusM`.
   - Hardened `projectRingPosInto` to validate finite `C > 0`, camera pose, target `RingPos`, and viewport/FOV/margin inputs, returning `distanceM = NaN` (with finite centre coordinates) on invalid geometry instead of propagating `NaN` into transforms.
   - Hardened `estimateSurveyHitPos` to reject non-finite pose/angles/distance and clamp arch `ts0` strictly into `[0, tiles)` against the `floorMod(-eps, tiles) === tiles` float64 wrap edge (`#683`).
   - Guarded `waypoints/panel.ts` `render()` and `syncLoop()` against post-`destroy()` restarts and hid marker slots whenever projected `distanceM`, `x`, or `y` is non-finite (preventing 60 fps `NaN` DOM transform thrashing).
3. **Discovery Toast (`packages/ui/src/panels/discovery-toast/panel.ts`)**
   - Switched `discoveryKey` to `safeFeatureRefKey(entry.ref)` so malformed refs never throw `RangeError`.
   - Added `destroyed` guard to `render()` and the `DISCOVERY_TOAST_MS` hide timer callback so post-`destroy()` renders never leak timers.
4. **Controls Hint (`packages/ui/src/panels/controls-hint/panel.ts`)**
   - Wrapped injected `api.storage` `getItem`/`setItem` calls in `try/catch` inside `safeStorage` (not only `globalThis.localStorage`).
   - Added `destroyed` guards to button and layout listeners and always returned a `destroy()` handle.
5. **Telemetry Notice (`packages/ui/src/panels/telemetry-notice/panel.ts`)**
   - Wrapped injected `api.storage` calls in `try/catch` inside `safeStorage`.
   - Guarded `new URL(loc.href)` in `syncTelemetryUrl` and `history.replaceState` in `try/catch` (using `el.ownerDocument.defaultView`) so opaque/sandboxed origins still execute `api.reload()`.
   - Added `destroyed` guards and returned `destroy()` removing the `el` `keydown` listener.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/ui run typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/ui run lint`: PASS (`biome check .`, 76 files, 0 issues)
- `pnpm --filter @arcward/ui test`: PASS (`32/32` test files, `177/177` tests — all Node + Chromium Playwright suites including `a11y.browser.test.ts` and new regression tests across all 7 test files; atlas 10k entries + 16 waypoints flush median `0.140 ms`, well under the `1 ms` UI budget)
- `TURBO_SCM_BASE=origin/main pnpm check`: PASS
