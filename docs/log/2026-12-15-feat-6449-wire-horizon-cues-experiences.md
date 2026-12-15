# 2026-12-15 — Wire Wave 40 WorldExperienceDeck, HorizonCuesPass Port Bridge & Field Guide Discovery (`#6449`, Refs `#5375`)

- **Scope:**
  - `apps/web/src/flags/horizon-cues.ts` (new lazy `living-ring` default flag, `stage: 'core'`, `order: 13`, `bootPorts: [{ worker: 'render', token: '__arcwardHorizonCuesPort' }]`)
  - `apps/web/src/experiences/{boot,render-bridge,boot-and-bridge.test}.ts`
  - `apps/web/src/options-drawer/life-density.ts` (`subscribeLifeDensity`)
  - `apps/web/src/workers/{default-render-bridges,render-bridges-lazy}.ts`
  - `apps/web/src/bench/{shot-clean-view,shot-clean-view.test}.ts` (add `'horizon-cues'` to `BENCH_DEFAULT_OPT_OUT_FLAGS` for `?benchShot=1`)
  - `tools/check/src/ratchets/default-flags-ceiling.ts` (`72 -> 73` for `horizon-cues` graduating under `living-ring`)
  - `README.md` (updated flags table via `pnpm --filter @arcward/web flags:doc`)
  - `docs/log/2026-12-15-feat-6449-wire-horizon-cues-experiences.md`
- **Base commit:** `de86b20ee` (`origin/main`), merged `origin/main@7878a8b3d`.
- **Touched zero outside scope:** Left `apps/web/vite.config.ts`, `dev/rolldown-chunks.ts`, `dev/default-boot-barrel.ts`, `dev/worklet-dist.test.ts`, and `packages/render/src/frame/**` untouched.

## What was missing (`origin/main@de86b20ee`)

- `packages/worldgen/src/features/experiences/deck.ts` (`generateWorldExperienceDeck`), `packages/render/src/horizon-cues/pass.ts` (`HorizonCuesPass`, registered in `passes-lazy.ts` & `render-pass-flags.ts`), and `apps/web/src/experiences/{controller,field-guide-bridge}.ts` were built and tested, and `apps/web/src/field-guide/{live-discoveries,experience-entries}.ts` already listened for `'arcward:world-experience'` and `'arcward:ring-specimen'` — but `apps/web/src/flags/horizon-cues.ts` and the main->render-worker `__arcwardHorizonCuesPort` MessagePort bridge did not exist, leaving `0` runtime callers.

## Changes

1. **Lazy Feature Flag (`apps/web/src/flags/horizon-cues.ts`):**
   - Registers `horizon-cues` (`stage: 'core'`, `defaults: { group: 'living-ring', order: 13 }`, `dropOnLowStart: true`) using `mountLazyFlag(() => import('../experiences/boot.ts'), ...)` with string-literal port token so bare `/` tick-0 preload stays untouched (`0 B` added) and Mobile/lowStart skips cleanly.
2. **Render-Worker MessagePort Relay (`apps/web/src/experiences/render-bridge.ts`, `apps/web/src/workers/{default-render-bridges,render-bridges-lazy}.ts`):**
   - Implements `createHorizonCuesSender` (satisfying `HorizonCuesSink`) and worker-side `attachHorizonCuesRenderBridge` (`sanitizeHorizonCueSites` bounded to `HORIZON_CUES_MAX_SITES = 8`, `onRing` ring isolation, `onPasses` WebGPU rebuild replay for `setSites`, `setSerenityGain`, and `setReducedMotion`).
   - Consolidated into `DEFAULT_BOOT_BRIDGE_PATHS` / `DEFAULT_RENDER_BRIDGE_MODULES` and mapped `O(1)` in `PORT_FLAG_TO_BRIDGE_PATH`.
3. **Lazy Main-Thread Coordinator (`apps/web/src/experiences/boot.ts`, `apps/web/src/options-drawer/life-density.ts`):**
   - Lazily builds regional `WorldExperienceDeck`s via `sharedMainRingContext` + `generateWorldExperienceDeck`, updates dynamically on macro-region cell boundaries and `app.onRingChange`, syncs `LifeDensityMode` via `subscribeLifeDensity` (`minimal -> (0,0)`, `serene -> (1, 0.75)`, `rich -> (1, 1)`), forwards `prefers-reduced-motion` + `A11Y_SETTINGS_CHANGE_EVENT`, and steps `WorldExperienceController` at `2 Hz` (`<= 0.05 ms` CPU) on `sim.on('view')` to emit `arcward:world-experience` discoveries into Field Guide.
4. **Visual Baseline Protection (`apps/web/src/bench/shot-clean-view.ts`):**
   - Added `'horizon-cues'` to `BENCH_DEFAULT_OPT_OUT_FLAGS` (`?bench=1` / `?benchShot=1`) so all `17/17` reference visual baselines remain `0.00%` unchanged.

## Checks

- Targeted Vitest + typecheck + ratchets passed after hook-signature & ceiling fixes (`echo-stones/render-bridge.test.ts`, `flags/builders-gate-and-rim-launch-plumes.test.ts`, `skeleton/flags-doc.test.ts`, `experiences/boot-and-bridge.test.ts`, `@arcward/tool-check:test:node` `29/29` / `225/225`).
- Full Stage 1 strict off-GPU check (`pnpm check --strict --browser=none`) and `index.html` bare `/` preload verification executed on committed branch head after merging `origin/main@7878a8b3d` (results recorded on Draft PR).
