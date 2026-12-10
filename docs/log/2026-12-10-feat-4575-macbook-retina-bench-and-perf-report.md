# 2026-12-10: MacBook Retina (`1440x900 @ DPR 2`) bench presets, `render.size` / `perf.device` telemetry, and Options performance report export (`#4575`)

- **Tool / Model:** Antigravity (`@render-trees`)
- **Branch:** `antigravity/feat-4575-macbook-retina-bench-and-perf-report`
- **Issue:** Closes `#4575` (paired with `#4578` internal pixel cap verification)

## What Was Done

1. **`render.size` obs telemetry (`packages/render/src/frame/renderer.ts`, `renderer.test.ts`):**
   - Added deduplicated `obs.event('render.size', { ow, oh, iw, ih, quality, cap })` emission whenever output dimensions, internal drawing dimensions, quality tier, or `#capInternalPixels` changes (resetting cached keys in `#teardown()`).
2. **MacBook Retina `1440x900 @ DPR 2` bench preset pack & reporting (`tools/bench/src/*`, `apps/web/src/bench/*`):**
   - Added `MACBOOK_RETINA_VIEWPORT` (`1440x900` CSS @ `deviceScaleFactor: 2`, `2880x1800` backing) and `MACBOOK_RETINA_SCENES` (`6` presets across `low` laptop and `high` hero tiers with dynres ON / no `?scale=fixed` on `great` bare, `coastal`, and `ref-into-the-ground`).
   - Added `--preset <name>` (`macbook`) CLI support and `--list` output, per-viewport/DPR `BrowserContext` reuse in `runBenchmarks()`, `render.size` + `gpuSumP50Ms`/`gpuSumP95Ms` collection in `apps/web/src/bench/collect.ts`, and `render.interval` / `gpu.* sum` / settled internal size summary lines in `formatTable()`.
3. **Device capability report, `perf.device` obs event, and Options export (`apps/web/src/perf-profiler/*`, `apps/web/src/app.ts`, `packages/ui/src/*`, `apps/web/src/flags/ui-onboarding-and-privacy.ts`):**
   - Created `apps/web/src/perf-profiler/device.ts` normalizing `tier` (`'laptop' | 'hero'`), `backingSize`, `internalSize` (from `render.size`), `navigator.hardwareConcurrency`, `navigator.deviceMemory`, and WebGPU adapter metadata + limits (`RECORDED_ADAPTER_LIMIT_KEYS`).
   - Wired `app.ts` to emit `obs.event('perf.device', ...)` at `firstFrame`, updated `FrameProfilerRing` and `perf-profiler/boot.ts` to expose device/tier/internal/backing details in snapshots and the HUD card, and added `"Performance Report"` (`Copy JSON`) in Options (`packages/ui/src/panels/options/panel.ts`) backed by `UiApi.getPerformanceReport()` in `ui-onboarding-and-privacy.ts`.

## Real Apple Metal 3 Measurements (`1440x900 @ DPR 2`, dynres ON)

Full tables and JSON are committed in:
- `docs/log/gpu/2026-12-10-perf-4575-macbook-retina-pixel-cap.md`
- `docs/log/gpu/2026-12-10-perf-4575-macbook-retina-pixel-cap.json`

Captured on our fast Apple Metal 3 dev Mac (`darwin-arm64`, Chrome `159.0.8154.6`, timestamp queries supported) comparing `#4578` default (`capPixels: true`) vs `?flags=no-internal-pixel-cap` (`capPixels: false`):

| Scene | Tier | Capped Internal Size | Capped `gpu.*` Sum p50 / p95 | Capped `render.interval` p50 / p95 | Uncapped Internal Size | Uncapped `gpu.*` Sum p50 / p95 | Uncapped `render.interval` p50 / p95 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `macbook-great-bare-low` | `low` | `2880x1800 -> 1367x854` | `4.29 / 9.13 ms` | `16.67 / 16.67 ms` | `2880x1800 -> 1620x1013` | `4.77 / 10.11 ms` | `17.22 / 17.83 ms` |
| `macbook-great-bare-high` | `high` | `2160x1350 -> 2429x1518` | `6.37 / 8.95 ms` | `17.22 / 17.86 ms` | `2160x1350 -> 2880x1800` | `7.43 / 12.68 ms` | `16.67 / 17.85 ms` |
| `macbook-coastal-low` | `low` | `2880x1800 -> 1367x854` | `5.80 / 12.54 ms` | `16.67 / 17.86 ms` | `2880x1800 -> 1620x1013` | `6.01 / 8.84 ms` | `16.67 / 17.83 ms` |
| `macbook-coastal-high` | `high` | `2160x1350 -> 2429x1518` | `8.41 / 12.72 ms` | `16.67 / 17.85 ms` | `2160x1350 -> 2880x1800` | `10.02 / 13.11 ms` | `17.22 / 17.87 ms` |
| `macbook-into-the-ground-low` | `low` | `2880x1800 -> 1093x684` | `7.89 / 14.76 ms` | `16.67 / 16.67 ms` | `2880x1800 -> 1620x1013` | `7.58 / 9.86 ms` | `16.67 / 17.83 ms` |
| `macbook-into-the-ground-high` | `high` | `2160x1350 -> 2429x1518` | `9.57 / 13.91 ms` | `16.67 / 17.85 ms` | `2160x1350 -> 2880x1800` | `10.66 / 14.30 ms` | `16.67 / 34.02 ms` |

- **Host caveat (`needs-gpu-check`):** These Metal 3 numbers come from our fast Apple Silicon dev Mac; verification on a base M1 / M2 MacBook Air (8 GB unified memory) still remains `needs-gpu-check`.

## Checks Run

- `pnpm exec biome check --vcs-enabled=false ...` on touched `.ts` files: PASS (`0` fixes).
- `pnpm --filter @arcward/{render,ui,web,tool-bench} exec tsc -p tsconfig.json --noEmit`: PASS.
- `node --experimental-strip-types tools/check/src/cli.ts`: PASS (`17/17` repo checks).
- `pnpm --filter @arcward/web build`: PASS (`2196` modules).
- `pnpm --filter @arcward/render exec vitest run --project node src/frame/renderer.test.ts`: PASS (`13/13` tests).
- `pnpm --filter @arcward/ui exec vitest run --project node src/panels/options/panel.test.ts`: PASS (`5/5` tests).
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/options/panel.browser.test.ts`: PASS (`4/4` tests).
- `pnpm --filter @arcward/web exec vitest run --project node src/app.test.ts src/bench/bench.test.ts src/perf-profiler/perf-profiler.test.ts` and full `--project node`: PASS (`238/238` files, `1396/1396` tests on pre-`2e6cfb6b2` merge; `17/17` post-merge targeted).
- `pnpm --filter @arcward/tool-bench exec vitest run src/`: PASS (`9/9` files, `54/54` tests).
- `pnpm check` on `6f114f2dd` passed `17/17` repo checks, `13/13` typecheck/lint/Node/build tasks (`10/10` tool-bench, `62/62` ui, `286/286` render, `245/245` web Node suites), and `3/4` browser suites (`50/50` ui, `176/177` render, `90/90` + `22/23` web); only `@arcward/tool-bench:test:browser` (`visual/visual.test.ts`) failed on stale `2026-12-09` baselines (`origin/main` `fd3b3c732` failed the exact same 3 views: `ref-high-day`, `ref-into-the-ground`, `ref-under-the-plate`), which were refreshed and merged in `#4630` (`43171ff09`).
- **Post-`#4630` / `#4574` / `#4634` / `#2283` `origin/main` merge (`d4aad7737`):** `pnpm install --frozen-lockfile --prefer-offline && pnpm check` passed (`pnpm check passed on d4aad7737 in 19 s`; `repo checks` `17/17`, `13/13` typecheck/lint/build/Node tasks: `@arcward/tool-bench` `10/10` `56/56`, `@arcward/ui` `62/62` `299/299`, `@arcward/render` `292/292` `2025/2025`, `@arcward/web` `248/248` `1438/1438`; browser suites: `@arcward/tool-bench` `1/1` `14/14`, `@arcward/ui` `50/50` `272/272`, `@arcward/render` `177 passed | 1 skipped (178)` `524 passed | 1 skipped (525)`, `@arcward/web` `chromium-isolated` `90/90` `238/238` + `vitest.copy.config.ts` `22 passed | 1 skipped (23)` `71 passed | 2 skipped (73)`; standalone `src/lagoon-manta/pass.browser.test.ts` `3/3` `p50=0.1086 ms`).
