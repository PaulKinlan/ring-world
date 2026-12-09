# Log: `feat-render-dust-devils` — World-Anchored Dust Devils (`?flags=dust-devils`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-taa`)
- **Branch:** `antigravity/feat-render-dust-devils` (`Refs #736`)
- **Scope:** 100% new isolated files (`0` edits to existing files, `flag-hub/*`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`).

## What was built

1. **`packages/render/src/dust-devils/` (`devils.ts`, `devils.wgsl`, `pass.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
   - `DustDevilsPass` (`order = DUST_DEVILS_PASS_ORDER = PASS_ORDER.clouds + 44 = 354`, gated by `flag = 'dust-devils'`, auto-discovered by `packages/render/src/frame/passes.ts`):
     - Packs up to `MAX_DUST_DEVILS = 12` dust vortices (`DUST_RIBBONS_PER_DEVIL = 14` tapered helical ribbons per vortex) in float64 `deltaPosS` ring-wrapped coordinates via zero-allocation `packDustDevilsInto` into pre-allocated `Float32Array` uniform (`48 B`) and storage (`384 B`) scratch buffers (`0` per-frame allocations inside `encode()`).
     - `devils.wgsl` resolves world positions with `cylinderCamRelPos`, enforces safe normalization (`len2 <= 1e-8`), tests reversed-Z `depthTex` occlusion (`textureLoad`), modulates warm mineral palettes (`ochre`, `terracotta`, `limestone`, `silt`) by sun visibility and WCAG-safe pulse rate (`DUST_DEVILS_WCAG_MAX_PULSE_HZ = 0.25`, frozen into calm static wisps under `reducedMotion`), and avoids infinite loops.
     - Emits zero GPU work in `'uninitialized'`, `'inactive'`, `'empty'`, `'vacuum'`, `'umbra'`, and `'zero-viewport'` states; coalesces directly into `ctx.sharedColorPass` when `!shared.hasDepth` via nested `try/finally` viewport restoration; guards async pipeline creation with `#initToken` and idempotent `destroy()`.
2. **`apps/web/src/dust-devils/` + `apps/web/src/flags/dust-devils.ts` (`vortex.ts`, `render-bridge.ts`, `boot.ts`, `devils.test.ts`, `flags/dust-devils.ts`):**
   - `computeDustDevilField` generates deterministic drifting dust vortices around `viewPos` gated by `@arcward/light` (`createLightSample`, `lightAtInto`) and `@arcward/detmath` (`clamp`, `dcos`, `dsin`, `floorMod`).
   - `attachDustDevilsRenderBridge` auto-discovers `DustDevilsPass` via `apps/web/src/workers/render-bridges.ts`, sanitizing clamped `MessagePort` payloads (`DUST_DEVILS_MAX_BRIDGE_ITEMS = 12`), ignoring stale `ringKey` packets, and safely tearing down on worker exit.
   - Lazy `?flags=dust-devils` flag (`0` bytes / `0` GPU cost on bare `/`) transfers `MessageChannel` port in `configure()`, mounts accessible `.aw-ui.aw-dust-devils` pill HUD via `boot.ts` with `Alt+Shift+N` shortcut, `#5106`-compliant IME/`Shadow DOM`/modal/editable guards, `html.aw-clean` + `body:has(.aw-ui.aw-clean)` screenshot hide rules, `0` `innerHTML`, `0` `!important`, `0` `.aw-ui[hidden]`, and full DOM + `<style>` teardown on `stop()`.

## Verification

- **Apple Metal 3 (`[gpu-lock]` solo):**
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/dust-devils/pass.browser.test.ts`: `1/1` file (`1/1` test) PASS in `239 ms` (`1.48 s` total; verified `discoverPasses` / `enabledPasses`, inactive/umbra/vacuum zero-draw gates, sunlit draw `sumRgb > 80`, `reducedMotion`, reversed-Z occlusion, `sharedColorPass` coalescing with `depthlessHost`, and `measureBudget` frame check).
- **CPU / Typecheck / Repo Checks:**
  - `pnpm exec biome check packages/render/src/dust-devils apps/web/src/dust-devils apps/web/src/flags/dust-devils.ts`: PASS.
  - `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck`: PASS.
  - `pnpm --filter @arcward/render exec vitest run --project node src/dust-devils/pass.test.ts`: `1/1` file (`3/3` tests) PASS.
  - `pnpm --filter @arcward/web exec vitest run --project node`: `143/143` files (`702/702` tests) PASS (including `src/dust-devils/devils.test.ts` `3/3` and `flag-hub/catalog.test.ts` auto-discovery).
  - `node tools/check/src/cli.ts`: PASS.
  - `pnpm --filter @arcward/web build`: PASS.
