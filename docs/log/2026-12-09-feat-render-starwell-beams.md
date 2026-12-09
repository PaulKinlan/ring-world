# Log: `feat-render-starwell-beams` — World-Anchored Starwell Optical Beams (`?flags=starwell-beams`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-taa`)
- **Branch:** `antigravity/feat-render-starwell-beams` (`Refs #736`)
- **Scope:** 100% new isolated files (`0` edits to existing files, `flag-hub/*`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`).

## What was built

1. **`packages/render/src/starwell-beams/` (`beams.ts`, `beams.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
   - `StarwellBeamsPass` (`order = STARWELL_BEAMS_PASS_ORDER = PASS_ORDER.clouds + 46 = 356`, gated by `flag = 'starwell-beams'`, auto-discovered by `packages/render/src/frame/passes.ts`):
     - Packs up to `MAX_STARWELL_BEAMS = 12` optical columns in float64 `deltaPosS(viewPos, beam.pos, circumferenceM)` ring-wrapped coordinates via zero-allocation `packStarwellBeamsInto` into pre-allocated `Float32Array` uniform (`48 B`) and storage (`384 B`) scratch buffers (`0` per-frame allocations inside `encode()`).
     - `beams.wgsl` transforms base & top endpoints with `cylinderCamRelPos`, protects every normalization with `len2 <= 1e-8` before `inverseSqrt`, tests reversed-Z `depthTex` occlusion (`textureLoad`), shades sapphire/turquoise/cyan Starwell skylight, bioluminescent vent, and horizon uplink palettes with WCAG-safe pulse (`<= 0.25 Hz`, `0 Hz` static shafts under `reducedMotion`), and contains zero infinite loops.
     - Emits zero GPU work in `'uninitialized'`, `'inactive'`, `'empty'`, `'vacuum'`, and `'zero-viewport'` states; coalesces directly into `ctx.sharedColorPass` when `!shared.hasDepth` via `try/finally` viewport restoration; guards async pipeline creation with `#initToken` and idempotent `destroy()`.
2. **`apps/web/src/starwell-beams/` + `apps/web/src/flags/starwell-beams.ts` (`shafts.ts`, `render-bridge.ts`, `boot.ts`, `beams.test.ts`, `flags/starwell-beams.ts`):**
   - `computeStarwellBeamField` deterministically anchors Starwell skylights, subterranean bioluminescent vents, and horizon uplinks around `viewPos` via `@arcward/light` (`createLightSample`, `lightAtInto`) and `@arcward/detmath` (`clamp`, `dcos`, `dsin`, `floorMod`).
   - `attachStarwellBeamsRenderBridge` auto-discovers `StarwellBeamsPass` via `apps/web/src/workers/render-bridges.ts`, sanitizing clamped `MessagePort` payloads (`STARWELL_BEAMS_MAX_BRIDGE_ITEMS = 12`), dropping stale `ringKey` packets, and tearing down cleanly.
   - Lazy `?flags=starwell-beams` flag (`0` bytes / `0` GPU work on bare `/`) hands off a `MessageChannel` in `configure()`, mounts accessible `.aw-sw-hud` pill (`data-panel="starwell-beams"`, no conflicting `.aw-ui` host class) with collision-free `Alt+Shift+W`, `#5106`-compliant IME / Shadow DOM (`composedPath()` in `try/catch`) / `dialog[open]` / `[aria-modal="true"]` / editable guards, `.aw-sw-hud[hidden]`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`, `0` `innerHTML`, `0` `!important`, scoped `onHostKeyDown` (`Space`/`Enter`/WASD/`Arrow*` isolated while `Escape`/`KeyH`/`Alt+Shift+W` pass), and full DOM + `<style>` teardown on `stop()`.

## Verification

- **Apple Metal 3 (`[gpu-lock]` solo):**
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/starwell-beams/pass.browser.test.ts`: `1/1` file (`1/1` test) PASS in `151 ms` (`4.58 s` total; verified `discoverPasses` / `enabledPasses`, empty/inactive/vacuum zero-draw gates, azure Starwell shafts `sumRgb > 80`, `reducedMotion`, reversed-Z occlusion, `sharedColorPass` coalescing with `depthlessHost`, and `measureBudget`).
- **CPU / Typecheck / Repo Checks:**
  - `pnpm exec biome check --write packages/render/src/starwell-beams apps/web/src/starwell-beams apps/web/src/flags/starwell-beams.ts`: PASS.
  - `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck`: PASS.
  - `pnpm --filter @arcward/render exec vitest run --project node src/starwell-beams/pass.test.ts`: `1/1` file (`3/3` tests) PASS.
  - `pnpm --filter @arcward/web exec vitest run --project node`: **`145/145` files (`709/709` tests) PASS** (`12.59 s`, including `src/starwell-beams/beams.test.ts` `3/3` and `flag-hub/catalog.test.ts` auto-discovery).
  - `node tools/check/src/cli.ts`: PASS.
  - `pnpm --filter @arcward/web build`: PASS.
