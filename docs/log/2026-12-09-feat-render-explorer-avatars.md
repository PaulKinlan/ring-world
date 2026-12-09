# 2026-12-09 — 3D Instanced Remote Explorer & AI-Agent Avatar Pass (`?flags=explorer-avatars`)

**Tool / Model:** Antigravity (Gemini 4 Neon)  
**Branch:** `antigravity/feat-render-explorer-avatars`  
**Context:** Multiplayer + MCP/WebMCP Phase 2 Render Layer (`?flags=explorer-avatars`, strictly disjoint new folders, auto-discovered by `discoverPasses()`, `render-bridges.ts`, and `#2328` Flag Hub with zero shared-registry edits).

## What Changed

- **`packages/render/src/avatars/` (`avatars.ts`, `avatars.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
  - Added `ExplorerAvatarsPass` (`?flags=explorer-avatars`, order `349 = PASS_ORDER.clouds + 39`, `< PASS_ORDER.resolve`):
    - `AvatarInterpolator`: smooth wrap-safe pose & shortest-angle yaw interpolation across sparse remote network ticks (`deltaPosS(..., ring.circumferenceM)`), teleport snap (`> 500 m`), stale peer pruning (`10 s`), and client-side `hideAgents` filtering.
    - Zero-allocation `packExplorerAvatarsInto()`: packs up to `64` remote actors (`128` max instances) across `explorer` (`mode 0`), `flycycle` (`mode 1`), and `ship` (`mode 2`) silhouettes, PLUS emits a **distinct elevated glowing geometric diamond/halo AI-Agent emblem (`mode 3`)** whenever `actorKind === 'agent'` so AI agents are never confused with human explorers!
    - `avatars.wgsl`: `cylinderCamRelPos` / `cylinderRotateNormal` inner-cylinder placement, reversed-Z `depthTex` occlusion, calm `0.30 Hz <= 0.35 Hz` WCAG 2.2 SC 2.3.1 pulse (frozen under `reducedMotion`), distance-adaptive minimum angular readability, coalescing into `ctx.sharedColorPass` with `#initToken` fencing, OOM cleanup, and zero GPU writes/draws when `count === 0` or all agents are hidden by `hideAgents`.
- **`apps/web/src/avatars/` (`interpolator.ts`, `render-bridge.ts`, `boot.ts`, `avatars.test.ts`) & `apps/web/src/flags/explorer-avatars.ts`:**
  - Auto-discovered `attachExplorerAvatarsRenderBridge` with strict sanitization (rejecting prototype keys & non-finite coords), `ringKey` gating, `hideAgents` forwarding, and `obs.error` pass isolation.
  - Lazy-loaded `attachExplorerAvatars` controller bridging `EXPLORER_AVATARS_EVENT` (`arcward:explorer-avatars`) + `WebAvatarInterpolator` + `Alt+Shift+V` `hideAgents` human-sovereignty toggle + `prefers-reduced-motion` + clean teardown (zero shared-index edits).

## Verification

- `biome check` across `packages/render/src/avatars`, `apps/web/src/avatars`, `apps/web/src/flags/explorer-avatars.ts`: PASS (`0` issues)
- `tsc --noEmit` across `@arcward/render`, `@arcward/web` (`tsconfig.json` + `tsconfig.node.json`): PASS (`0` errors)
- `node tools/check/src/cli.ts`: PASS (all 14 checks)
- `@arcward/render` Node `src/avatars/pass.test.ts`: **1/1 file, 5/5 tests PASS**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU `src/avatars/pass.browser.test.ts`: **1/1 file, 1/1 test PASS** (0 GPU validation errors, distinct AI-Agent diamond emblem, `hideAgents` filter, reversed-Z depth occlusion, 0-draw idle)
- `@arcward/web` Node (`avatars/avatars.test.ts`, `flag-hub/catalog.test.ts`, `skeleton/flags.test.ts`, `workers/render-bridges.test.ts`): **4/4 files, 15/15 tests PASS**
- `@arcward/web vite build`: PASS
