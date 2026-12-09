# Session Log — Landing-Zone Beacons & Approach Glide-Slope Guidance (`?flags=landing-beacons`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`ui-craft` worker)
- **Date:** 2026-12-09
- **Branch:** `antigravity/feat-craft-landing-beacons` (Refs `#331`, `#1115`)

## Scope & Architecture

Implemented opt-in `?flags=landing-beacons` (`0` bundle bytes and `0` GPU work on bare `/` boots; `100%` new isolated files with `0` edits to existing files, `packages/core`, `index.ts`, `public.ts`, `flags/registry.ts`, `flags/flag-hub.ts`, `workers/render.ts`, `pnpm-lock.yaml`, or `.github/workflows`):

1. **Render Pass (`packages/render/src/landing-beacons/`):**
   - `beacons.ts`, `beacons.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`:
   - `flag = 'landing-beacons'`, `order = PASS_ORDER.clouds + 26 = 336`, `MAX_LANDING_BEACONS = 16`.
   - Projects ground landing-pad guidance rings (`pad`) and sky-visible vertical beacon columns (`pillar`) with reversed-Z `depthTex` occlusion, subtle WCAG-safe (`<= 0.4 Hz`) beacon pulsing, `reducedMotion` static brightness parity, `sharedColorPass` + `try/finally` pass cleanup, `#initToken` stale-init cancel guard, `0` GPU work when dormant/empty, and idempotent `destroy()`.
2. **Scanner, Render Bridge & HUD (`apps/web/src/landing-beacons/` & `apps/web/src/flags/landing-beacons.ts`):**
   - `scanner.ts`: deterministic terrain-flatness landing-pad scanner (`0` banned `Math.*`/`Date`/`**`) and seam-wrapping `classifyApproach` (`TOUCHDOWN`, `CLEAR`, `APPROACH`, `STEEP`, `CRUISE`).
   - `render-bridge.ts`: `attachLandingBeaconsRenderBridge` (auto-discovered by `workers/render-bridges.ts`) with `!Array.isArray` payload checks, `typeof port.addEventListener === 'function'` guard, `safeRingKey(spec)` isolation, `Array.isArray(passes)` guard, and per-item sanitization.
   - `boot.ts` & `flags/landing-beacons.ts`: lazy-loaded `attachLandingBeacons` with `0`-`innerHTML` accessible Approach Glide-Slope HUD (`aria-live="polite"`, `:focus-visible`, `forced-colors`, `prefers-reduced-motion`), collision-free `Shift+D` (`KeyD`, per `#5539`) lock cycler, full `#5106` keyboard & Clean View (`html.aw-clean` + `body:has(.aw-ui.aw-clean)` CSS + `doc.querySelector?.('.aw-ui.aw-clean') != null`, `[aria-modal="true"]:not([hidden])`, `dialog[open]`, `isComposing`/`keyCode === 229`, Shadow DOM `composedPath()[0]`, `host` `keydown` `stopPropagation()` isolating focused `Space`/button input from bubbling to game input while preserving `Shift+D`, `0` `.aw-ui[hidden]`, `0` `!important`), clean `stop()` DOM + `<style>` teardown, and `.then(...).catch(...)` `MessagePort` cleanup.
   - `scanner.test.ts`: deterministic scanning, seam-wrapped approach states, awaited `MessageChannel` delivery (`vi.waitFor(..., { interval: 5 })`), malformed bridge inputs, `#5106` `Shift+D` / Clean View / modal / host `Space` `stopPropagation()` guards, HUD/style `stop()` teardown, and flag `configure`/`apply` lifecycle (`0` raw `performance.now()`).

## Verification (Post-Final Edit)

- `pnpm biome check --write apps/web/src/landing-beacons` + `packages/render/src/landing-beacons`: **PASS**
- `pnpm --filter @arcward/render exec tsc --noEmit` & `pnpm --filter @arcward/web exec tsc --noEmit`: **PASS**
- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm --filter @arcward/render exec vitest run --project node src/landing-beacons/`: **`1/1` file (`2/2` tests) PASS**
- `pnpm --filter @arcward/web exec vitest run --project node`: **`129/129` files (`642/642` tests) PASS** (`7.40s`, plus `src/landing-beacons/scanner.test.ts` `5/5` re-run post-edit)
- `pnpm --filter @arcward/web build`: **PASS** (`760ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/landing-beacons/pass.browser.test.ts`: **`1/1` PASS** (`193ms`, `1.90s`, real Metal 3 Chromium on prior commit `03ef5181`; `pass.ts` change wraps `rp?.end()` inside nested `try/finally`)
