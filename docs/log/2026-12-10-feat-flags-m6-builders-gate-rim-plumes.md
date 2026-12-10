# 2026-12-10 — Wire Live `?flags=builders-gate` & `?flags=rim-launch-plumes` M6 Runtime Bridges

**Agent:** `[antigravity gemini-4-neon]`
**Branch:** `antigravity/feat-flags-m6-builders-gate-rim-plumes`
**Refs:** `#1394`, `#2219`, `#3313`, `#3325`, `#4831`

## What I Built
Wired both freshly merged M6 orbital sky render passes (`BuildersGatePass` PR #3313 order `337` and `RimLaunchPlumesPass` PR #3325 order `339`) into live playable runtime behind lazy feature flags with zero default-boot cost on bare `/`:

- **`packages/render/src/index.ts`:** Re-exported `BuildersGatePass`, `createBuildersGatePass`, `BUILDERS_GATE_FLAG`, `BUILDERS_GATE_PASS_ORDER`, `BUILDERS_GATE_MAX_HDR`, `BUILDERS_GATE_SHADER_{WGSL,F16_WGSL}`, `RimLaunchPlumesPass`, `createRimLaunchPlumesPass`, `RIM_LAUNCH_PLUMES_FLAG`, `RIM_LAUNCH_PLUMES_PASS_ORDER`, `RIM_LAUNCH_PLUMES_MAX_HDR`, `RIM_LAUNCH_PLUMES_SHADER_{WGSL,F16_WGSL}`, and public option/state types.
- **`apps/web/src/flags/builders-gate.ts` + `apps/web/src/builders-gate/{boot,render-bridge}.ts`:**
  - Zero eager static value imports from `@arcward/*` heavy packages (`bundle-diet.test.ts` clean, dormant on bare `/`).
  - Transfers a dedicated `MessagePort` (`__arcwardBuildersGatePort`) to the render worker, auto-discovered by `apps/web/src/workers/render-bridges.ts`, driving `BuildersGatePass.setGateState(...)`, `setReducedMotion(...)`, and `setRing(...)` with stale `ringKey` guards and full teardown on `stop()`.
  - Optional zero-coupling listener on `arcward:system-space-render` boosts containment charge during orbital transitions, plus `arcward:builders-gate-state` custom event support.
- **`apps/web/src/flags/rim-launch-plumes.ts` + `apps/web/src/rim-launch-plumes/{boot,render-bridge}.ts`:**
  - Zero eager static value imports from `@arcward/*` heavy packages (`bundle-diet.test.ts` clean, dormant on bare `/`).
  - Transfers a dedicated `MessagePort` (`__arcwardRimLaunchPlumesPort`) to the render worker, auto-discovered by `apps/web/src/workers/render-bridges.ts`, driving `RimLaunchPlumesPass.setOverride(...)`, `setReducedMotion(...)`, and `setRing(...)` with stale `ringKey` guards and full teardown on `stop()`.
  - Optional zero-coupling listener on `arcward:system-space-render` surges plume intensity along `launchArcProgress`, plus `arcward:rim-launch-plumes-state` custom event support.
- **`apps/web/src/flags/builders-gate-and-rim-launch-plumes.test.ts`:** Unit tests covering unique flag registration, bare `/` dormancy, `MessagePort` transfer/cleanup, early `stop()` race safety, config sanitization, end-to-end render-worker bridge syncing, ring-swap stale-key rejection, `reducedMotion`, and M6 `arcward:system-space-render` coupling.

## Verification
- `node tools/check/src/cli.ts`: **17/17 PASS** (including `imports`, `exports`, `pr-quality-guards`)
- `biome check` (`8` files): **0 issues**
- `tsc -p packages/render/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `@arcward/render` Node Vitest (`src/frame/passes.test.ts`, `src/builders-gate/pass.test.ts`, `src/rim-launch-plumes/pass.test.ts`): **3/3 files, 15/15 PASS (`1.45 s`)**
- `@arcward/web` Node Vitest (`src/flags/builders-gate-and-rim-launch-plumes.test.ts`, `src/workers/render-bridges.test.ts`, `src/skeleton/bundle-diet.test.ts`, `src/skeleton/flags.test.ts`): **4/4 files, 20/20 PASS (`2.38 s`)**
- `@arcward/web` `vite build`: **PASS (`1,932` modules, `1.02 s`)**
