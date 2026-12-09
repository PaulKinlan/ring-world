# 2026-12-09 — 3D Ringworld Chord-Drive Ballistic Arc Pass (`?flags=chord-arc`)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/feat-render-chord-arc`  
**Context:** Concept Sweep Lens 2 #4a — 3D Ringworld Chord-Drive Ballistic Arc Ribbon Pass (`?flags=chord-arc`, strictly disjoint from all active tracks, auto-discovered by `discoverPasses()`, `render-bridges.ts`, and `#2328` Flag Hub with zero shared registry edits).

## What Changed

- **`packages/render/src/chord-arc/` (`arc.ts`, `chord-arc.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
  - Added `ChordArcPass` (`?flags=chord-arc`, order `348 = PASS_ORDER.clouds + 38`, `< PASS_ORDER.resolve`):
    - Zero-allocation `packChordArcInto()` transforms up to `64` ballistic points into `63` contiguous camera-relative cylindrical ribbon segments + `1` altitude apex marker + `1` landing target ring (`65` max instances) using wrap-safe `deltaPosS(..., ring.circumferenceM)`.
    - `chord-arc.wgsl` curves segments authentically in 3D inner-cylinder coordinates (`cylinderCamRelPos`, `cylinderRotateNormal`) with distance-adaptive ribbon width, animated directional pulse dashes (`0.28 Hz <= 0.35 Hz` WCAG 2.2 SC 2.3.1 calm cadence, frozen under `reducedMotion`), atmospheric -> vacuum -> re-entry color regime gradient, altitude apex diamond/halo beacon above `airTopM`, concentric floor-aligned landing target ring, and reversed-Z `depthTex` occlusion.
    - Coalesces directly into `ctx.sharedColorPass` via `createSharedColorPipelines` / `resolveSharedColorPipeline` / `applySharedColorViewport`, with `#initToken` async init fencing, OOM buffer cleanup, and zero GPU writes/draws when dormant, empty (`< 2` points), or zero-viewport.
- **`apps/web/src/chord-arc/` (`render-bridge.ts`, `boot.ts`, `chord-arc.test.ts`) & `apps/web/src/flags/chord-arc.ts`:**
  - Auto-discovered `attachChordArcRenderBridge` MessagePort bridge with strict payload sanitization, `ringKey` gating, and `obs.error` pass isolation.
  - Lazy-loaded `attachChordArc` projects real `@arcward/sim` `planChordHop()` trajectories directly into the 3D WebGPU pass: syncs live with `?flags=chord-drive` (`CHORD_DRIVE_EVENT`) target locks & flight phases when active, and projects a deterministic scenic arch trajectory when `?flags=chord-arc` is launched standalone (`Alt+Shift+C` visibility toggle, `prefers-reduced-motion` reactive, clean teardown).

## Verification

- `biome check` across `packages/render/src/chord-arc`, `apps/web/src/chord-arc`, `apps/web/src/flags/chord-arc.ts`: PASS (`0` issues)
- `tsc --noEmit` across `@arcward/render`, `@arcward/web` (`tsconfig.json` + `tsconfig.node.json`): PASS (`0` errors)
- `node tools/check/src/cli.ts`: PASS (all 13 checks)
- `@arcward/render` Node Vitest `src/chord-arc/pass.test.ts`: **1/1 file, 5/5 tests PASS**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/chord-arc/pass.browser.test.ts`: **1/1 file, 1/1 test PASS** (luminous 3D ribbon + apex + landing ring with 0 WebGPU validation errors, reversed-Z occlusion, dormant/empty 0 draws)
- `@arcward/web` Node Vitest (`src/chord-arc/chord-arc.test.ts`, `src/flag-hub/catalog.test.ts`, `src/skeleton/flags.test.ts`, `src/workers/render-bridges.test.ts`): PASS
- `@arcward/web vite build`: PASS
