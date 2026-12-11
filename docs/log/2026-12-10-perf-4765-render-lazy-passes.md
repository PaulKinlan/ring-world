# Session Log: Lazy Render Worker Pass Loading (`Refs #4765` Slice #1)

- **Date:** 2026-12-10
- **Author:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/perf-4765-render-lazy-passes` (based on `origin/main` @ `9673b46ee`)
- **Scope:** `Refs #4765` Slice #1 — Lazy Render Worker pass loading + `@arcward/render` tree-shaking (zero overlap with `prepass/`, `water/`, `reflections/`, `terrain/select.ts`, `resolve/`).

## Problem

On `origin/main` (`9673b46ee`), booting the Render Worker on bare `/` eagerly downloaded and parsed a `4,777.34 kB` raw / `1,457.51 kB` gz `@arcward/render` monolith (`5,552.78 kB` raw / `1,719.55 kB` gz total Render Worker boot closure) containing all `162` `packages/render/src/*/pass.ts` modules and WGSL shaders — even though only `25` passes are enabled on bare `/` and `137` optional passes are dormant:

1. `packages/render/src/frame/passes.ts` used `import.meta.glob<PassModule>('../*/pass.ts', { eager: true })`, and `Renderer` dynamically imported `./passes.ts`, which was also statically re-exported by `packages/render/src/index.ts` (triggering Vite's `[INEFFECTIVE_DYNAMIC_IMPORT]` warning and folding all `162` passes into one chunk).
2. `packages/render/package.json` lacked `"sideEffects": false`, and `apps/web/src/workers/render.ts`, `apps/web/src/bench/workers/render.ts`, and `apps/web/src/options-drawer/boot.ts` dynamically imported the full `@arcward/render` namespace (`import('@arcward/render')`), preventing Rolldown from tree-shaking `discoverPasses()` and optional barrel pass exports out of the Render Worker and Options Drawer bundles.
3. `packages/render/src/frame/renderer.ts` statically imported `CraftPass` (`../craft/pass.ts`) and `ShaderDebugPass` (`../shader-debug/pass.ts`) solely for `instanceof` checks and `CraftTelemetry` helpers, and `packages/render/src/atmosphere-hifi/hifi-sky-pass.ts` imported `SKY_PASS_ORDER` from `../sky/pass.ts` (dragging the `69.50 kB` raw / `20.85 kB` gz legacy M1 `SkyPass` onto bare `/` even when `atmo-hifi` superseded it).

## Changes

- **`packages/render/package.json`:** Declared `"sideEffects": false` (verified zero CSS imports and zero top-level DOM/global mutations in `packages/render/src/`).
- **`packages/render/src/frame/pass-filter.ts`:** Added shared `PassMeta`, `LazyPassEntry`, `isPassEnabled(meta, flags, ring)`, and `enabledLazyPasses(entries, flags, ring)` (preserving `enabledPasses()` behavior 1:1).
- **`packages/render/src/frame/passes-lazy.ts`:** Added static `PASS_METADATA` (`162` pass folders -> `{ flag, supersededBy }`), non-eager `import.meta.glob<PassModule>('../*/pass.ts')`, `discoverLazyPasses()`, and `loadEnabledPasses()` with graceful lazy-probe fallback for any unlisted pass.
- **`packages/render/src/frame/passes.ts` & `packages/render/src/index.ts`:** Preserved synchronous `discoverPasses()` for tests and docs checks; re-exported `pass-filter.ts` helpers directly from `index.ts` and exported `discoverLazyPasses`, `loadEnabledPasses`, `PASS_METADATA`, `enabledLazyPasses`, `isPassEnabled`, `LazyPassEntry`, and `PassMeta`.
- **`packages/render/src/craft/telemetry.ts` & `packages/render/src/craft/pass.ts`:** Extracted pure `MutableCraftTelemetry`, `defaultCraftTelemetry`, and `copyCraftTelemetry` into `craft/telemetry.ts` and re-exported them from `craft/pass.ts`.
- **`packages/render/src/sky/geometry.ts`, `packages/render/src/sky/pass.ts`, `packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`:** Moved `SKY_PASS_ORDER = 260` to `sky/geometry.ts` (re-exported by `sky/pass.ts`) so `HifiSkyPass` no longer pulls superseded M1 `SkyPass` into bare `/` bundles.
- **`packages/render/src/frame/renderer.ts`:**
  - Replaced `import('./passes.ts').then(m => m.discoverPasses())` with unified `PassSlot` slots backed by `discoverLazyPasses()` (or explicit `opts.passes` / `opts.lazyPasses`).
  - Pre-warms only enabled active pass chunks in parallel with `createGpu()` during `#setup()` so lazy splitting adds zero serial waterfall latency, while retaining failed load promises until `#teardown()` so a broken chunk is never double-fetched during boot and cleanly retries on device recovery.
  - Dynamically loads newly enabled passes (such as the `5` closed-cylinder auto-passes on runtime `setRing(open -> caps)`) in parallel inside `#mountAdditionalPasses`, caching loaded modules across `caps -> open -> caps` transitions and aborting stale mid-load mounts on generation change.
  - Replaced static `CraftPass` / `ShaderDebugPass` imports with structural type guards (`isCraftPass` strictly matching `p.name === 'craft'` + `setCraftState`, `isShaderDebugPass` matching `setMode` + `setSplitX` + `requestProbe`).
- **`apps/web/src/workers/{render,render-boot}.ts`, `apps/web/src/bench/workers/{render,render-boot}.ts`, `apps/web/src/options-drawer/{boot,oneill-spec}.ts`:** Wrapped dynamic worker and habitat-spec entry points with narrow static-import shims so `@arcward/detmath` pre-seeding order (`detmath-seed.test.ts`) stays intact while Rolldown tree-shakes `@arcward/render` down to the exact imported symbol.
- **`apps/web/dev/worklet-dist.test.ts`:** Updated AudioWorklet detection to match `/\bregisterProcessor\s*\(/` (plus `workletsMissingRegister` check on `/^worklet-.+\.js$/`, keeping exact `37` AudioWorklet bundles) so newly-split render `wind-*.js` pass chunks are not misclassified as AudioWorklet bundles.
- **`packages/render/src/frame/passes-lazy.test.ts`:** Added 7 tests verifying 100% 1:1 `PASS_METADATA` parity against every on-disk `src/*/pass.ts` and `discoverPasses()`, `enabledLazyPasses` vs `enabledPasses` parity across bare-`/` / M1 fallback / closed-cylinder flag sets, zero-eager-load isolation + unlisted fallback, source import guards, and `Renderer` lazy pre-warm / `setRing(caps)` on-demand load / cache reuse / failed-load single-attempt isolation / stale mid-load cancellation / structural `setCraftState` & `ShaderDebug` routing.

## Bundle Measurements (`pnpm --filter @arcward/web build`, `origin/main` @ `9673b46ee`)

Measured back-to-back on the same `origin/main` (`9673b46ee`) commit using Vite `8.3.8` production builds (`apps/web/dist/assets/*.js`, Node `zlib.gzipSync`):

| Metric | Before (`9673b46ee`) | After (this branch) | Delta |
| --- | ---: | ---: | ---: |
| **Total bare-`/` Render Worker JS** (static boot + all `25` active pass chunks) | `5,686,042 B` (`5,552.78 kB`) raw / `1,760,818 B` (`1,719.55 kB`) gz (`10` chunks) | `2,767,054 B` (`2,702.20 kB`) raw / `892,643 B` (`871.72 kB`) gz (`60` chunks) | **`-2,918,988 B` (`-2,850.57 kB`, `-51.3%`) raw / `-868,175 B` (`-847.83 kB`, `-49.3%`) gz** |
| **Static Render Worker boot closure** (before active pass dynamic `import()`) | `5,686,042 B` (`5,552.78 kB`) raw / `1,760,818 B` (`1,719.55 kB`) gz | `894,945 B` (`873.97 kB`) raw / `298,339 B` (`291.35 kB`) gz (`9` chunks) | **`-4,791,097 B` (`-4,678.81 kB`, `-84.3%`) raw / `-1,462,479 B` (`-1,428.20 kB`, `-83.1%`) gz** |
| **Active bare-`/` pass chunks** (`25` active passes, `51` chunks, M1 `sky` leak = `false`) | bundled in `4,777.34 kB` monolith | `1,872,109 B` (`1,828.23 kB`) raw / `594,304 B` (`580.38 kB`) gz | split & pre-warmed in parallel with `createGpu()` |
| **Dormant passes kept off bare `/`** (`137` of `162` passes, `139` split chunks) | `0` (`0 B`) | `2,947,645 B` (`2,878.56 kB`) raw / `1,104,705 B` (`1,078.81 kB`) gz | **`137` dormant passes never fetched on bare `/`** |
| **Options Drawer habitat switcher** (`src-DkynfVqJ.js` -> `oneill-spec`) | `2,471.18 kB` raw / `694.14 kB` gz | `5,531 B` (`5.40 kB`) raw / `2,574 B` (`2.51 kB`) gz (`5` chunks) | **`-2,465.78 kB` raw / `-691.63 kB` gz** |
| **Largest JS chunk in `apps/web/dist/assets`** | `4,777.34 kB` raw / `1,457.51 kB` gz | `1,314.55 kB` raw / `439.61 kB` gz | **`-3,462.79 kB` raw / `-1,017.90 kB` gz** |
| **`[INEFFECTIVE_DYNAMIC_IMPORT]` warnings** | `1` (`packages/render/src/frame/passes.ts`) | **`0`** | eliminated |

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/frame/passes-lazy.test.ts`: `7/7` × 10 PASS (`0` flakes).
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/passes.test.ts src/frame/passes-lazy.test.ts src/frame/renderer.test.ts src/craft/wiring.test.ts`: `4/4` files / `30/30` tests PASS.
- `pnpm --filter @arcward/web exec vitest run --project node src/integration/detmath-seed.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags-doc.test.ts`: `3/3` files / `16/16` tests PASS.
- Off-GPU `pnpm check --browser=none` (uncached `7/7` Turbo tasks, `63 s`):
  - `19/19` repo checks passed (`16.4 s`, incl. `layers`, `imports`, `exports`, `wgsl`, `ip-hygiene`, `test-hygiene`, `pr-quality-guards`).
  - `@arcward/render`: `lint` (`1,139` files), `typecheck`, `test:node` **`295/295` files / `2,091/2,091` tests**.
  - `@arcward/web`: `lint` (`980` files), `typecheck`, `build` (`4.26 s`, `0` `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings), `test:node` **`273/273` files / `1,552/1,552` tests**.
- Full uncached `[gpu-lock]` `pnpm install --frozen-lockfile --prefer-offline && pnpm check` after merging green `origin/main` (`e94ac091e`, post-`#4792`):
  - `19/19` repo checks PASS.
  - `@arcward/render`: `lint` (`1,139` files), `typecheck`, `test:node` **`295/295` files / `2,096/2,096` tests**, and **`@arcward/render:test:browser` (0-cached real Apple Metal 3 GPU): `177 passed | 1 skipped (178)` files / `529 passed | 1 skipped (530)` tests PASS**.
  - `@arcward/web`: `lint` (`992` files), `typecheck`, `build` (`0` `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings), `test:node` (`278/278` files / `1,565/1,565` tests), and **`@arcward/web:test:browser` (`chromium-isolated` `96/96` files / `257/257` tests PASS; `vitest.copy.config.ts` `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)` PASS)**.
