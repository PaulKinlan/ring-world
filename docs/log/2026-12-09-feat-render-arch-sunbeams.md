# Session Log — Ringworld Arch Sunbeams Volumetric Light-Shaft Pass (`?flags=arch-sunbeams`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`ui-craft` worker)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-render-arch-sunbeams` (Refs `#736`)

## Scope & Architecture

Implemented opt-in `?flags=arch-sunbeams` (`0` bundle bytes and `0` GPU work on bare `/` boots; `100%` new isolated files with `0` edits to existing files, `packages/core`, `index.ts`, `public.ts`, `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `pnpm-lock.yaml`, or `.github/workflows`):

1. **WebGPU Render Pass (`packages/render/src/arch-sunbeams/`):**
   - `sunbeams.ts`, `sunbeams.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`:
   - Auto-discovered via `import.meta.glob` behind `flag = 'arch-sunbeams'` at `order = PASS_ORDER.clouds + 32 = 342` (`< PASS_ORDER.resolve` `800`).
   - Renders volumetric crepuscular light shafts angling along the Ringworld sun vector (`deltaPosS` + `cylinderCamRelPos` / `CYLINDER_MATH_WGSL`, up to `MAX_SUNBEAM_SHAFTS = 16`, `amber-gold` & `zenith-crisp` palettes) with `midLen2 <= 1e-8` safe billboard normalization (`0` `normalize(0)` UB), reversed-Z `textureLoad(depthTex)` occlusion, WCAG `<= 0.25 Hz` drift (`reducedMotion` static glow), `sharedColorPass` coalescing (nested `try { rp?.end(); } finally { #colorAttachment.view = undefined; }`), `#initToken` async guard, `0` GPU work when dormant, full-eclipse (`!sunVisible && skyLight <= 0.03`), vacuum, or empty, `0` per-frame allocs, and idempotent `destroy()`.
2. **Crepuscular Layout, Render Bridge & Pill HUD (`apps/web/src/arch-sunbeams/` & `apps/web/src/flags/arch-sunbeams.ts`):**
   - `rays.ts`: deterministic shaft & penumbra layout using `@arcward/light` (`lightAtInto`) + `@arcward/detmath` (`0` banned `Math.*`/`Date`/`**`, `ts0 = 1e308` & `NaN`/`-0` safe).
   - `render-bridge.ts`: auto-discovered `attachArchSunbeamsRenderBridge` (`!Array.isArray(msg)`, `Object.hasOwn(..., '__arcwardArchSunbeamsPort')`, `typeof port.addEventListener === 'function'`, `safeRingKey(spec)`, `Array.isArray(passes)`, ring-mismatch `latestBatch` guard, `active=false` on `clear`/mismatch).
   - `boot.ts` & `flags/arch-sunbeams.ts`: lazy-loaded `attachArchSunbeams` (`0`-`innerHTML`, discrete `role="status"` + `aria-live="polite"` span, diff-checked HUD text writes, `z-index: 9`, `:focus-visible`, `forced-colors`, `prefers-reduced-motion`), collision-free `Alt+Shift+B` (`e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyB'`), full `#5106` compliance (`html.aw-clean` + `body:has(.aw-ui.aw-clean)` CSS + `.aw-ui.aw-clean` key guard, `try/catch` around `hasOpenModalDialog` and `[aria-modal="true"]:not([hidden])` with fall-through, `isComposing`/`keyCode === 229`, Shadow DOM `composedPath()[0]`, `host` `keydown` `stopPropagation()` passing `Escape` cleanly, `if (stopped)` post-stop safety, `stop()` DOM + `<style>` teardown), and `.then(...).catch(...)` `obs.error` + `MessagePort` cleanup.
   - `sunbeams.test.ts`: sunlit + `ts0=1e308`/vacuum/`NaN` shaft tests, awaited `MessageChannel` delivery (`setReducedMotion`, non-empty `send`, `clear` via `vi.waitFor(..., { interval: 5 })`), `#5106` `Alt+Shift+B` / Clean View / `dialog[open]` / `doc.activeElement` / throwing `querySelector` / `host` `Space` isolation & `Escape` pass-through / post-`stop()` / `<style>` teardown + flag lifecycle (`0` raw `performance.now()`).

## Verification (Post-Final Edit)

- `pnpm biome check --write packages/render/src/arch-sunbeams apps/web/src/arch-sunbeams apps/web/src/flags/arch-sunbeams.ts` + `@arcward/render lint` (`556` files) & `@arcward/web lint` (`389` files): **PASS**
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck`: **PASS**
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm --filter @arcward/render exec vitest run --project node src/arch-sunbeams/pass.test.ts`: **`1/1` file (`3/3` tests) PASS** (`617ms`)
- `pnpm --filter @arcward/web exec vitest run --project node`: **`129/129` files (`651/651` tests) PASS** (`7.39s`)
- `pnpm --filter @arcward/web build`: **PASS** (`668ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/arch-sunbeams/pass.browser.test.ts`: **`1/1` PASS** (`365ms`, `1.72s`, real Metal 3 Chromium)
