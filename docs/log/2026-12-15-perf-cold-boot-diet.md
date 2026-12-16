# 2026-12-15: Sever `reflections`/`craft` leaks from `default-passes` & isolate `render-boot` core chunk (#6633, Refs #5374)

- **Issue:** #6633 (`Refs #5374`)
- **Branch:** `antigravity/perf-cold-boot-diet` (from `origin/main@96eb60a4f`)
- **Role:** `[antigravity m4-mcp-key]`

## Root Causes

Profiling the bare `/` production chunk graph (`apps/web/dist/assets`) on `origin/main@96eb60a4f` revealed four cold-boot coupling leaks on the render worker startup path (`render-boot` -> `default-passes`):

1. **`packages/render/src/water/shaders.ts` -> `../reflections/pass.ts`**: `water/shaders.ts` imported `REFLECTION_AT_WGSL` from `../reflections/pass.ts` (which merely re-exports `reflection-sample.wgsl?raw`), statically pulling the entire Stage-2 reflections pass (`ssr.ts`, `probe.ts`, `ssr-*-wgsl.ts`, `probe.wgsl`, `hiz.wgsl`, `ssr.wgsl`, `~150 KB` source) into `default-passes` and `render-shared`.
2. **`packages/render/src/terrain/pass.ts` -> `../craft/pass.ts`**: `terrain/pass.ts` imported `copyCraftTelemetry` / `defaultCraftTelemetry` / `MutableCraftTelemetry` from `../craft/pass.ts` instead of `../craft/telemetry.ts`, statically pulling the Stage-2 craft pass (`particles.ts`, `motion-reactive.ts`, `craft.wgsl`, craft WASM helpers, `~75 KB` source) into `default-passes` and `render-shared`.
3. **`packages/render/src/resolve/reactive.ts` mixed Stage-0 target helpers with Stage-1 WGSL shader builders**: `frame/nextgen-hooks.ts` (loaded by `render-boot`) only needs `createReactiveMaskTarget` from `resolve/reactive.ts`, but `reactive.ts` also imported `resolve.wgsl?raw`, `resolve-compute.wgsl?raw`, and `resolve-seed.wgsl?raw`, pulling Stage-1 resolve shaders into `render-boot` / `render-core-shared`.
4. **`apps/web/dev/rolldown-chunks.ts` lacked a Stage-0 `render-core-shared` split and omitted Stage-2 render dirs from `RENDER_STAGE2_SHARED_GROUP`**: Stage-0 `render-boot` shared a single `525 KB` (`156.5 KiB` gz9) `render-shared` chunk with Stage-1/Stage-2 passes, and Stage-2 helpers (`artifacts`, `craft`, `frame/cell-cache.ts`, `horizon-cues`, `meadow-butterflies`, `reflections`, `shelter-hearth`, `signal-cairns`, `terrain/synthetic*`) pooled into `render-shared`.

## Changes

- **`packages/render/src/water/shaders.ts`**: import `reflectionSampleWgsl` directly from `../reflections/reflection-sample.wgsl?raw` (byte-for-byte identical to `REFLECTION_AT_WGSL` in `reflections/pass.ts`; public `REFLECTION_AT_WGSL` export preserved).
- **`packages/render/src/terrain/pass.ts`**: import `copyCraftTelemetry`, `defaultCraftTelemetry`, and `MutableCraftTelemetry` directly from `../craft/telemetry.ts`.
- **`packages/render/src/resolve/shaders.ts`** (new) & **`packages/render/src/resolve/reactive.ts`** & **`packages/render/src/resolve/pass.ts`**: extract `buildResolveWgsl`, `buildResolveComputeWgsl`, `buildResolveSeedWgsl`, `RESOLVE_COMPUTE_MOTION_BODY`, and `selectSeedModuleCode` into `resolve/shaders.ts`; `resolve/reactive.ts` remains pure TS (`createReactiveMaskTarget`, `computeReactiveBlend`), and `resolve/pass.ts` continues re-exporting the public `buildResolve*` builders unchanged.
- **`apps/web/dev/rolldown-chunks.ts`**: add `RENDER_CORE_SHARED_GROUP` (`render-core-shared`, `priority: 18`, worker target) for Stage-0 `render-boot` shared helpers, and expand `RENDER_STAGE2_SHARED_GROUP` (`priority: 17`) with `artifacts`, `craft/(?!(?:telemetry|lookahead)\.ts$)`, `frame/cell-cache.ts`, `horizon-cues`, `meadow-butterflies`, `reflections/(?!reflection-sample\.wgsl)`, `shelter-hearth`, `signal-cairns`, and `terrain/synthetic(?:\.ts$|[\\/]|-wasm[\\/])`.
- **`apps/web/dev/worklet-dist.test.ts`** & **`packages/render/src/resolve/reactive.test.ts`**: tighten `renderClosureGz` ceiling from `290,000 B` -> `155,000 B`, add non-regression guards asserting `render-boot` isolates on `render-core-shared` with zero `render-shared` / `render-stage2-shared` chunks and `default-passes` pulls zero `render-stage2-shared` chunks (`<= 375,000 B` gz), and verify `resolve/reactive.ts` has zero `.wgsl` imports.

## Measurements (`pnpm --filter @arcward/web build` + `dev/worklet-dist.test.ts`)

| Metric | Baseline (`96eb60a4f`) | After `#6633` | Delta | Ratchet / Budget |
| --- | ---: | ---: | ---: | ---: |
| `render-boot` static closure (raw) | `844,485 B` (`5` chunks) | `364,689 B` (`5` chunks) | **`-479,796 B` (-56.8%)** | — |
| `render-boot` static closure (gz6 / `worklet-dist`) | `273,175 B` | `128,204 B` (`128,340 B` in test build) | **`-144,971 B` (-53.1%)** | `<= 155,000 B` (was `290,000 B`) |
| `render-boot` static closure (gz9) | `272,621 B` | `128,103 B` | **`-144,518 B` (-53.0%)** | — |
| `default-passes` static closure (raw) | `1,357,491 B` (`7` chunks) | `1,119,574 B` (`6` chunks) | **`-237,917 B` (-17.5%)** | — |
| `default-passes` static closure (gz9) | `410,429 B` | `344,906 B` (`345,678 B` gz6) | **`-65,523 B` (-16.0%)** | `<= 375,000 B` gz6 |
| `render-shared` chunk (raw / gz9) | `524,912 B` / `160,295 B` | `238,494 B` / `80,169 B` | **`-286,418 B` / `-80,126 B` (-50.0%)** | — |
| `render-core-shared` chunk (raw / gz9) | — | `44,397 B` / `15,609 B` | new Stage-0 split | — |
| `default-passes` entry (gz9) | `178,749 B` | `184,803 B` | `+6,054 B` (inlined `resolve/shaders.ts` from `render-shared`) | `<= 198,000 B` |
| `jsAssets` / `preloads` / `bootClosure` | `670` / `8` / `71` | `670` / `8` / `71` | `+0` / `+0` / `+0` | `<= 700` / `<= 10` / `<= 75` |
| `worldgen-boot` / `boot-features` entry (gz9) | `7,340 B` / `90,900 B` | `7,340 B` / `90,900 B` | `+0 B` / `+0 B` | `<= 12,000 B` / `<= 102,000 B` |

### `render-boot` closure breakdown (after `#6633`, `0` `render-shared` / `0` `render-stage2-shared`)
- `render-boot-*.js`: `150,728 B` raw / `48,226 B` gz6 (`48,169 B` gz9)
- `core-shared-*.js`: `118,973 B` raw / `45,454 B` gz6 (`45,434 B` gz9)
- `audio-light-shared-*.js`: `50,347 B` raw / `18,689 B` gz6 (`18,683 B` gz9)
- `render-core-shared-*.js`: `44,397 B` raw / `15,627 B` gz6 (`15,609 B` gz9)
- `rolldown-runtime-*.js`: `244 B` raw / `208 B` gz6 (`208 B` gz9)

## Verification

- **Stage 1 off-GPU (`aef8c0b4e`, `0` Chromium):** `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` -> `pnpm check passed on aef8c0b4e in 44 s` (`repo checks` `24/24` in `4.8 s`, `@arcward/render:test:node` `346/346` / `2,563/2,563`, `@arcward/web:test:node` `473/473` / `2,885/2,885`, `bundle-budget: passed`).
- **Stage 2 full browser + real GPU (`c5dda6cc2`, merged onto `origin/main@ee8298b02`, default `maxWorkersCap: 1`, `0` reruns):**
  - `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict` -> **`pnpm check passed on c5dda6cc2 in 180 s`**:
    - `repo checks` (`24/24`, `layers..ratchets`): passed in `4.5 s`
    - `typecheck, lint, Node tests, and build (affected)`: `7/7` in `31.9 s` (`@arcward/render:test:node` `346/346` / `2,563/2,563`; `@arcward/web:test:node` `473/473` / `2,885/2,885`, `[worklet-dist] jsAssets=670 preloads=8 bootClosure=71 renderClosureGz=128354 defaultPassesClosureGz=345820`)
    - `bundle-budget ratchet (post-build)`: `passed`
    - `@arcward/render:test:browser` (`0` cached, `0` reruns): `193 passed | 1 skipped (194)` files / `591 passed | 1 skipped (592)` tests in `50.3 s`
    - `@arcward/collector` + `@arcward/web:test:browser` (`0` cached, `0` reruns): `3/3` in `92.8 s` (`chromium-isolated` `144/144` / `504/504`; `chromium` `22 passed | 1 skipped (23)` / `75 passed | 2 skipped (77)`)
  - **`@arcward/tool-bench test:browser` (`apple · metal-3`, `0` reruns):** **`17/17` passed in `20.16 s`** (`ref-first-light` `0.02%` 14/57600 px, `ref-from-the-ridge` `1.24%` 717/57600 px, `ref-high-day` `0.65%` 377/57600 px, `ref-into-the-ground` `0.05%` 31/57600 px, `ref-into-the-star` `0.17%` 100/57600 px, `ref-long-dusk` `0.04%` 23/57600 px, `ref-under-the-plate` `0.30%` 173/57600 px).
  - **`Workers Builds: arcward`**: `completed / success` on `c5dda6cc2`.
