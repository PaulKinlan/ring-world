# Session Log — Thermal Updraft Plumes WebGPU Pass & Streamer (`?flags=thermal-plumes`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`ui-craft` worker)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-render-thermal-updraft-plumes` (Refs `#331`, `#736`)

## Scope & Architecture

Implemented opt-in `?flags=thermal-plumes` (`0` bundle bytes and `0` GPU work on bare `/` boots; `100%` new isolated files with `0` edits to existing files, `packages/core`, `index.ts`, `public.ts`, `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `pnpm-lock.yaml`, or `.github/workflows`):

1. **WebGPU Render Pass (`packages/render/src/thermal-plumes/`):**
   - `plumes.ts`, `plumes.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`:
   - Auto-discovered via `import.meta.glob` behind `flag = 'thermal-plumes'` at `order = PASS_ORDER.clouds + 28 = 338` (`< PASS_ORDER.resolve` `800`).
   - Renders translucent additive rising spiral helical updraft ribbons (`12` per column) and core dust/pollen lift wisps (`4` per column) across up to `MAX_THERMAL_PLUMES = 12` columns (`192` instances max), with float64 `deltaPosS` seam wrapping, reversed-Z `textureLoad(depthTex)` occlusion, WCAG `<= 0.35 Hz` (`<= 0.4 Hz`) modulation, `reducedMotion` zero-drift static mode, `sharedColorPass` coalescing (`try/finally` fallback cleanup), `#initToken` stale-init cancel guard, `0` GPU writes/draws when dormant/empty/vacuum, `0` per-frame allocations, and idempotent `destroy()`.
2. **Thermal Sampler, Render Bridge & Pill HUD (`apps/web/src/thermal-plumes/` & `apps/web/src/flags/thermal-plumes.ts`):**
   - `sampler.ts`: queries `@arcward/sim` `collectThermalColumns` around the player view, sorts nearest columns first, caps at `12`, wraps across the `s = 0` seam, and reports core `insideId` / `insideLiftMps` (`0` banned `Math.*`/`Date`/`**`).
   - `render-bridge.ts`: auto-discovered `attachThermalPlumesRenderBridge` validating `!Array.isArray(msg)`, `Object.hasOwn(msg, '__arcwardThermalPlumesPort')`, `typeof port.addEventListener === 'function'`, `safeRingKey(spec)`, `Array.isArray(passes)`, sanitized plume payloads, and `active=false` on `clear` / unmatched ring swaps.
   - `boot.ts` & `flags/thermal-plumes.ts`: lazy-loaded `attachThermalPlumes` (`0`-`innerHTML`, discrete `role="status"` + `aria-live="polite"` text span, `z-index: 9`, `:focus-visible`, `forced-colors`, `prefers-reduced-motion`), collision-free `Shift+S` (`THERMAL_PLUMES_HOTKEY_CODE = 'KeyS'` per `#5539`), `#5106` Clean View (`html.aw-clean` + `body:has(.aw-ui.aw-clean)` CSS + `doc.querySelector?.('.aw-ui.aw-clean') != null`, `[aria-modal="true"]:not([hidden])`, `dialog[open]`, `isComposing`/`keyCode === 229`, Shadow DOM `composedPath()[0]`, `host` `keydown` `stopPropagation()` isolating focused `Space` from game jump while preserving `Shift+S`, `0` `.aw-ui[hidden]`, `0` `!important`), clean `stop()` DOM + `<style>` teardown, and `.then(...).catch(...)` `MessagePort` cleanup.
   - `plumes.test.ts`: deterministic column sampling across `s = 0`, awaited `MessageChannel` `setReducedMotion`/`clear` delivery (`vi.waitFor(..., { interval: 5 })`), malformed bridge inputs, `#5106` `Shift+S` / Clean View / modal / host `Space` `stopPropagation()` guards, `stop()` DOM + `<style>` teardown, and flag `configure`/`apply` lifecycle (`0` raw `performance.now()`).

## Verification (Post-Final Edit)

- `pnpm exec biome check apps/web/src/thermal-plumes/ packages/render/src/thermal-plumes/`: **PASS** (`8` files, `0` issues)
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/web exec tsc --noEmit`: **PASS**
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm --filter @arcward/render exec vitest run --project node src/thermal-plumes/`: **`1/1` file (`3/3` tests) PASS** (`446ms`)
- `pnpm --filter @arcward/web exec vitest run --project node`: **`129/129` files (`649/649` tests) PASS** (`6.56s`; `src/thermal-plumes/` `1/1`, `3/3`, `575ms`)
- `pnpm --filter @arcward/web build`: **PASS** (`773ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/thermal-plumes/pass.browser.test.ts`: **`1/1` PASS** (`324ms`, `1.45s`, real Metal 3 Chromium on `5552d3a4`; follow-up WGSL change adds `midLen2 <= 1e-8` early return around `-pMid * inverseSqrt(midLen2)`)
- **v2 polish (`6c114416`):** `querySelector`/`hasOpenModalDialog` `try/catch` fall-through in `shouldIgnoreThermalPlumesKeyEvent`, `if (stopped)` in `setVisible`/`onReducedMotionChange`/`onHostKeyDown`, `Escape`/`KeyH`/`Shift+S` bubble preservation, `midLen2 <= 1e-8` WGSL UB guard, `latestBatch` ring mismatch skip, plus regression tests.
