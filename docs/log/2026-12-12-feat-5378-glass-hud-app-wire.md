# Track D Slice 2C: `?flags=glass-hud` End-to-End Wiring & 3D `world-screens` Graduation (`Refs #5378, Refs #5374`)

- **Date:** 2026-12-12
- **Branch:** `antigravity/feat-5378-glass-hud-app-wire`
- **Design:** [`docs/design/66-html-in-canvas-glass-hud.md`](../design/66-html-in-canvas-glass-hud.md), [`docs/decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md`](../decisions/2026-12-12-html-in-canvas-glass-hud-and-world-screens.md)

## Summary of Changes

1. **Render Pass Discovery (`@arcward/render`):**
   - Added [`packages/render/src/glass-hud/pass.ts`](../../packages/render/src/glass-hud/pass.ts) (`GLASS_HUD_FLAG = 'glass-hud'`, `flag`, default factory `createGlassHudRenderPass`) and registered `'glass-hud': { flag: 'glass-hud' }` in [`packages/render/src/frame/passes-lazy.ts`](../../packages/render/src/frame/passes-lazy.ts) + `['glass-hud', 'glass-hud']` in [`apps/web/src/flag-hub/render-pass-flags.ts`](../../apps/web/src/flag-hub/render-pass-flags.ts).
2. **Main-Thread Boot, Lazy Worker Bridge & 1-Click Options Toggle (`apps/web/src/glass-hud/`, `flags/glass-hud.ts`, `workers/render-bridges-lazy.ts`):**
   - Added [`apps/web/src/flags/glass-hud.ts`](../../apps/web/src/flags/glass-hud.ts) (`stage: 'opt-in'`, `ownerIssue: 5378`) opening a lazy `MessageChannel` (`__arcwardGlassHudPort` mapped O(1) in `PORT_FLAG_TO_BRIDGE_PATH`) to `glass-hud/render-bridge.ts` and dynamically mounting [`apps/web/src/glass-hud/boot.ts`](../../apps/web/src/glass-hud/boot.ts) (`attachGlassHud`) with zero cold-boot bloat when off and automatic accessible DOM fallback on unsupported browsers / `forced-colors` / Clean View (`aw-clean`).
   - Added [`apps/web/src/glass-hud/options-toggle.ts`](../../apps/web/src/glass-hud/options-toggle.ts) (`attachGlassHudOptionsToggle`), lazily attached after `app.started` in [`apps/web/src/skeleton/wire.ts`](../../apps/web/src/skeleton/wire.ts), injecting a 1-click **Frosted Glass HUD (WebGPU Visor)** toggle row into `dialog.aw-opt-dialog` (alongside Flag Hub visibility via `glass-hud.ts` `hub` metadata).
3. **3D `world-screens` Graduation (`apps/web/src/flags/web-world-screen-atlas.ts`):**
   - Graduated `world-screens` (`stage: 'core'`, `defaults: { group: 'world-objects', order: 5 }`) so desktop high defaults get 3D Flycycle/Ship cockpit panels, hand-held Ring Atlas tablet & Transit boards (when `?flags=transit`), while `lowStart` (`?q=low` / mobile `coarse-pointer`) and `?flags=no-world-screens` skip cleanly with full DOM fallback and Clean View coverage (`world-screens/atlas/model.ts` + `clean-view-coverage.test.ts`).
4. **Docs:** Updated [`docs/design/66-html-in-canvas-glass-hud.md`](../design/66-html-in-canvas-glass-hud.md) and regenerated [`README.md`](../../README.md) via `pnpm --filter @arcward/web flags:doc`.

## Verification

- **Off-GPU check (Part 1):** Pending run on committed head.
- **Browser & WebGPU integration (Part 2):** Pending `[chromium-slot]`.
