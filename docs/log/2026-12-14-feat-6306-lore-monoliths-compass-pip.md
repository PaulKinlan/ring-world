# 2026-12-14 Feat `#6306` — Hero-Landmark Lore Scan & Compass Bearing Pip

**Author:** `[antigravity player-controller]`
**Issue:** `#6306` (`enhancement`, `size-M`)
**Branch:** `antigravity/feat-6306-lore-monoliths-compass-pip`

## Summary of Changes

1. **Hero Landmark Inscriptions (`apps/web/src/lore-decoder/site-scan.ts`)**:
   - Queried `@arcward/worldgen`'s `heroLandmarksNear(ctx, pos, 2000, 16)` in both `scanSiteInscriptionsSync` and time-sliced `scanSiteInscriptionsSliced`.
   - Synthesized inscriptions and render items for non-Option-B-window hero monoliths (`glyphSizeM = 1.35`), portals (`1.45`), and trailhead spires (`1.4`), preserving model-site inscription ordering and keeping anchor slots reserved inside `MAX_RENDER_INSCRIPTIONS = 64`.
   - Returned `heroLandmarks` on `ScanSiteInscriptionsResult` so `lore-decoder` retains local hero landmark targets without re-querying.

2. **Subtle Compass Bearing Pip (`packages/ui/src/panels/compass/*`, `packages/ui/src/types.ts`, `packages/ui/src/index.ts`)**:
   - Added optional `targetBearingDeg?: number | null` and `targetLabel?: string` to `UiState`.
   - Added `compassRelativeBearingDeg`, `compassTargetPipLayout`, `COMPASS_PIP_EDGE_PAD_PX = 18`, `COMPASS_TARGET_EVENT = 'arcward:compass-target'`, `COMPASS_READY_EVENT = 'arcward:compass-ready'`, and `packages/ui/src/panels/compass/public.ts` (regenerating `@generated` `packages/ui/src/index.ts` via `exports-cli`).
   - Added muted `.aw-compass-pip` markup/styling (`pointer-events: none`, `[hidden]`, `[data-clamped='left'|'right']`, zero `!important`, `prefers-reduced-motion: reduce`, `forced-colors: active` `Highlight` support) plus dual `UiState` / `arcward:compass-target` listener support and clean listener removal on `destroy()`.

3. **Exploration Target & `first-light:next` Wiring (`apps/web/src/lore-decoder/compass-pip.ts`, `journey-bridge.ts`, `boot.ts`)**:
   - Added `resolveCompassPipTarget` & `sanitizeEchoStoneTargets` prioritizing active `journeyClue` targets first, then nearest unstudied hero landmark or nearby echo stone within `800 m` (outside `12 m` underfoot proximity) using shortest ring-wrapped azimuth `atan2(du, ds)`.
   - Wired `onFirstLightNext` in `journey-bridge.ts` and `boot.ts` to immediately sync the resolved sister monolith/ruin clue onto the compass pip and surface a gentle non-intrusive status hint (`Compass: <label> (<bearing>) · Shift+L`) when not in Clean View, while also subscribing to `ECHO_STONES_EVENT` (`arcward:echo-stones`) / `COMPASS_READY_EVENT` (`arcward:compass-ready`) and clearing the pip cleanly on `stop()`.

## Verification (Stage 1 Off-GPU Node & Strict Check)

- `pnpm exec biome check --write packages/ui/src apps/web/src/lore-decoder`: passed (`334` files checked, `0` errors).
- `pnpm --filter @arcward/ui exec vitest run --project node`: `73` files / `369` tests passed (including compass pip wraparound, edge clamping, hiding, `UiState` precedence, DOM event handshake, prototype guard, and `destroy()` teardown tests).
- `pnpm --filter @arcward/web exec vitest run --project node src/lore-decoder/`: `4` files / `23` tests passed (`refreshNow` budget measured at `0.2258 ms/call` normalized / `0.3150 ms` raw vs `0.5 ms` limit; hero landmark scan, approach whisper, echo-stone priority, `first-light:next` clue hint, `800 m` range guard, and `stop()` cleanup verified).
- Pending Stage 2 (`[chromium-slot]` gated by `@coordinator`): strict browser tests in Chromium once slot is granted.
