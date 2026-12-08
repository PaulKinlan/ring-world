# 2026-12-08 — Issue #736 (Item 4): Suppress legacy M1 sky & atmosphere when `atmo-hifi` is active

- **Author:** `[antigravity hydrogen-l-tf-xhigh]`
- **Branch:** `antigravity/opt-736-atmo-hifi-skip-m1-atmosphere`
- **Issue:** `Refs #736` (Item 4: eliminate legacy M1 `atmosphere` + `sky` double-execution under `?flags=atmo-hifi`)

## Root cause found

Two separate gaps caused `?flags=atmo-hifi` in the real game and `12`-flag `ref-high-day` benchmarks to still execute legacy M1 `SkyPass` (`0.44 / 0.85 ms` in `#736`) and `AtmospherePass` (`0.87 / 1.69 ms` in `#736`), while skipping the actual M1.5 `HifiSkyPass` and `AtmosphereHifiApplyPass`:

1. **Missing suppression in render pass discovery and web default flags:**
   - `packages/render/src/frame/passes.ts` (`enabledPasses`) checked `mod.flag` only; `sky/pass.ts` (`render-sky`) and `atmosphere/pass.ts` (`render-atmosphere`) had no declarative way to stand down when `atmo-hifi` was enabled.
   - `apps/web/src/skeleton/wire.ts` puts both `'render-sky'` and `'render-atmosphere'` into `SKELETON_DEFAULT_FLAGS`, and had no `apps/web/src/flags/atmo-hifi.ts` handler stripping them from `opts.workerFlags` when `?flags=atmo-hifi` is active.
2. **Incomplete auto-discovery for the `atmosphere-hifi` trio:**
   - Only `packages/render/src/atmosphere-hifi/pass.ts` (`AtmosphereHifiPass`, order `20`) existed under `src/*/pass.ts`. `HifiSkyPass` (`order = 260`) and `AtmosphereHifiApplyPass` (`order = 300`) required a direct `prepare` constructor argument and had no `src/*/pass.ts` modules, so `discoverPasses()` never instantiated them in the production worker or `tools/bench`!

## What changed

- [`packages/render/src/frame/passes.ts`](../../packages/render/src/frame/passes.ts): Added optional `supersededBy?: readonly string[]` on `PassModule` and filtered superseded pass entries inside `enabledPasses()`.
- [`packages/render/src/atmosphere/pass.ts`](../../packages/render/src/atmosphere/pass.ts) & [`packages/render/src/sky/pass.ts`](../../packages/render/src/sky/pass.ts): Exported `supersededBy: readonly string[] = ['atmo-hifi']` so legacy M1 `sky` and `atmosphere` are omitted whenever `atmo-hifi` is enabled.
- [`packages/render/src/atmosphere-hifi/prepare-lookup.ts`](../../packages/render/src/atmosphere-hifi/prepare-lookup.ts): Added `HifiAtmosphereSource` and `HifiPrepareResolver` for shared steady-state `O(1)` lookup of the sibling `'atmosphere-hifi'` pass via `ctx.passes`, reset on `destroy()`.
- [`packages/render/src/atmosphere-hifi/hifi-sky-pass.ts`](../../packages/render/src/atmosphere-hifi/hifi-sky-pass.ts) & [`packages/render/src/atmosphere-hifi/apply-pass.ts`](../../packages/render/src/atmosphere-hifi/apply-pass.ts): Made the `prepare` constructor argument optional (resolved via `HifiPrepareResolver` when auto-discovered; existing explicit-injection callers unchanged).
- [`packages/render/src/hifi-sky/pass.ts`](../../packages/render/src/hifi-sky/pass.ts) & [`packages/render/src/atmo-hifi-apply/pass.ts`](../../packages/render/src/atmo-hifi-apply/pass.ts): Added auto-discovery `flag = 'atmo-hifi'` entries for `HifiSkyPass` and `AtmosphereHifiApplyPass`.
- [`apps/web/src/flags/atmo-hifi.ts`](../../apps/web/src/flags/atmo-hifi.ts): Registered `atmo-hifi` web flag handler stripping `'render-sky'` and `'render-atmosphere'` from `opts.workerFlags` when active.
- [`packages/render/src/frame/passes.test.ts`](../../packages/render/src/frame/passes.test.ts), [`packages/render/src/atmosphere-hifi/pass.browser.test.ts`](../../packages/render/src/atmosphere-hifi/pass.browser.test.ts), [`apps/web/src/flags/atmo-hifi.test.ts`](../../apps/web/src/flags/atmo-hifi.test.ts): Added Node and live-WebGPU `Renderer` integration tests covering suppression and zero-error execution of `['atmosphere-hifi', 'hifi-sky', 'atmo-hifi-apply']`.

## Checks & measurements

- **Lint / format:** `pnpm exec biome check` on all 12 touched files — `0` errors (`31 ms`).
- **Repo / typecheck:**
  - `pnpm turbo run typecheck` — `25/25` packages PASS.
  - `node tools/check/src/cli.ts` — `repo checks passed: layers, imports, determinism, task files, wgsl`.
  - `pnpm --filter @arcward/web build` — PASS (`362 modules`, `331 ms`).
- **Unit tests (Node):**
  - `pnpm --filter @arcward/render exec vitest run --project node` — `78/78` files, `472/472` PASS (`4.65 s`, post-merge `main@b6cbea0`).
  - `pnpm --filter @arcward/web exec vitest run --project node` — `32/32` files, `195/195` PASS (`5.31 s`, post-merge `main@b6cbea0`).
- **Browser WebGPU tests (`chromium-isolated`, headless Chromium):**
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/atmosphere-hifi/pass.browser.test.ts src/atmosphere/pass.browser.test.ts src/sky/pass.browser.test.ts` — `3/3` files, `24/24` PASS (`1.91 s`; `atmo-hifi-seam-128x72.json` `0.02%`, `atmos-seam-128x72.json` `0.00%`).
  - `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/skeleton/skeleton.browser.test.ts` — `1/1` file, `13/13` PASS (`19.42 s`).
- **Real GPU diagnostic (`apple · metal-3`, `isSoftware: false`, `timestamps: true`, `1920x1080`, headless Chrome `159.0.8154.6`):**
  - 8 s `ref-high-day` scene (`/r/amber-hollow/basne-gen/158.72,457.728?class=tuned&t=0.5&look=12,11`, 12 flags: `render-hifi,atmo-hifi,taa,render-shadows,render-ambient,render-reflections,render-clouds,render-post,render-water,micro-life,sky-delighters,digging`):
    - `errors`: `[]`, `firstFrameMs`: `575.345 ms`
    - Legacy `gpu.sky` & `gpu.atmosphere`: **omitted / not run (`0` samples)**
    - `gpu.atmosphere-hifi` (`161` samples): `p50 = 0.036 ms`, `p95 = 0.096 ms`, `p99 = 0.190 ms`, `max = 0.198 ms`
    - `gpu.hifi-sky` (`161` samples): `p50 = 0.387 ms`, `p95 = 1.006 ms`, `p99 = 1.407 ms`, `max = 1.407 ms`
    - `gpu.atmo-hifi-apply` (`161` samples): `p50 = 1.112 ms`, `p95 = 2.507 ms`, `p99 = 2.855 ms`, `max = 2.930 ms`
    - `render.frame` (`655` samples): `p50 = 0.570 ms`, `p95 = 3.448 ms`, `max = 8.525 ms`; `render.interval`: `p50 = 17.219 ms`, `p95 = 17.838 ms`
  - **Follow-up note for `#736`:** Now that `HifiSkyPass` and `AtmosphereHifiApplyPass` actually execute in the 12-flag stack, `gpu.atmo-hifi-apply` itself measures `p50 = 1.112 / p95 = 2.507 ms` at `1920x1080` and `gpu.hifi-sky` measures `p50 = 0.387 / p95 = 1.006 ms` — eliminating the `~1.31 / 2.54 ms` legacy `sky` + `atmosphere` waste (`0.44/0.85` + `0.87/1.69 ms`) unblocks accurate profiling and potential optimization of `atmo-hifi-apply` in a follow-up PR.
