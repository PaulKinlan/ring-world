# 2026-12-09 — render-ecology (`#1626`)

- **Tool & model:** `[antigravity gemini-flash-next]` (`render-sky` worker)
- **Issue:** `#1626` (`feat(render/ecology): opt-in ?flags=ecology world-anchored vitality & pollen/spore pass`)
- **Task Spec:** `docs/tasks/render-ecology.md`
- **Branch:** `antigravity/feat-render-ecology`

## What I did

Implemented Wave M3-A **`render-ecology`** behind `?flags=ecology` (`ECOLOGY_FLAG = 'ecology'`), strictly contained inside `packages/render/src/ecology/**` + `docs/tasks/render-ecology.md` (`0` edits to `packages/render/src/index.ts`, `packages/render/src/frame/*`, `packages/core`, `pnpm-lock.yaml`, or `apps/web/`):

1. `packages/render/src/ecology/types.ts`:
   - `ECOLOGY_PASS_ORDER = PASS_ORDER.clouds + 15` (`325`), `ECOLOGY_LAPTOP_COUNT = 72`, `ECOLOGY_HERO_COUNT = 128`, `ECOLOGY_WCAG_MAX_PULSE_HZ = 0.25`.
   - Zero-alloc `computeEcologyBlendInto`, `computeEcologyCameraWrapInto`, and `packEcologyUniformsInto` converting ecological telemetry (`totalProducer`, `totalConsumer`, `damage`, `growthScale`, `wetnessScale`, `seasonPhaseDeg`) or ring-seeded baseline into canopy pollen, meadow seed-drift, and damp moisture spore gains with vacuum (`airDensity <= 0.005`), high-altitude (`>= 140 m`), and `prefers-reduced-motion` (`driftScale = 0.15`, `pulseHz = 0`) clamping.
2. `packages/render/src/ecology/ecology.wgsl`:
   - Torus-wrapped instanced billboard pass reading reversed-Z `depthTex` directly (`textureDimensions` > 0 guards, `centerClip.w <= 1e-6`, `max(..., 1e-4)` divisors, zero `pow(0, y)` UB) so draws coalesce into depthless `sharedColorPass` without opening an extra render target load/store.
3. `packages/render/src/ecology/pass.ts`:
   - Auto-discovered via `discoverPasses()` exporting `flag = ECOLOGY_FLAG` and `default` factory.
   - `#initToken` async cancellation guard, sync `createRenderPipeline` fallback, post-compile `paramsBuffer` creation with OOM rollback, finite partial-`targets` fallback, `try/finally` standalone attachment view cleanup, zero-draw skips (`inactive`, `vacuum`, `altitude`, `low-gain`, `zero-viewport`), and `sharedColorPass` coalescing.
4. `packages/render/src/ecology/{pass.test.ts,pass.browser.test.ts}`:
   - Pure Node + mocked GPU lifecycle + real Chromium WebGPU coverage (`discoverPasses`, vacuum skip, dormant `setActive(false)` skip, reducedMotion, reversed-Z occluder, depthless coalescing) using Rule-9 `measureBudget` (`0` raw `performance.now()`).

## Verification & measurements

- `pnpm biome check --write packages/render/src/ecology/`: `4/4` files clean
- `pnpm --filter @arcward/render exec vitest run --project node`: `120/120` test files (`762/762` tests) PASS
  - `src/ecology/pass.test.ts` `encode CPU`: `0.0442 ms` (`0.0416 ms` norm, factor `1.53`, real budget `0.25 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ecology/pass.browser.test.ts`: `1/1` file (`2/2` tests) PASS in `1.69 s`
  - `frame CPU+submit`: `0.085 ms` (factor `1.00`, 10x CI cap `50 ms`)
- Apple Metal 3 headless benchmark (`Chrome`, `great-noon-walk__ecology`, `disable_timestamp_query_quantization`):
  - `1080p_high` (`1920x1080`): `gpu.ecology p50 = 0.000 ms` (coalesced cleanly into `sharedColorPass`), `render.frame = 1.878 ms p50`, `errors: []`
  - `1440p_hero` (`2560x1440`): `gpu.ecology p50 = 0.000 ms` (coalesced cleanly into `sharedColorPass`), `render.frame = 1.881 ms p50`, `errors: []`
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm turbo run typecheck lint --affected`: `4/4` tasks PASS (`438/438` `@arcward/render` lint + `307/307` `@arcward/web` lint + typechecks)
- `pnpm --filter @arcward/web build`: PASS
