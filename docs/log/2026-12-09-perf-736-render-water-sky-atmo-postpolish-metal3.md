# Core Engine Post-Polish Metal 3 Audit & Hygiene (`water`, `sky`, `atmosphere`, `noctilucent-clouds`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`render-terrain`)
- **Branch:** `antigravity/perf-736-render-water-sky-atmo-postpolish-metal3`
- **Base commit:** `b4d0de24f5cacc74fe1825fd9280529948dbb6c4` (`git merge-tree --write-tree origin/main HEAD` verified conflict-free against latest `origin/main` `dd78d80bd68cfcd2fadbc17d39f9892886be424f`)
- **Refs:** `#736`, `#2280`
- **Owned paths:** `packages/render/src/water/{water.wgsl,pass.ts,pass.test.ts}`, `packages/render/src/sky/{sky.wgsl,pass.ts,pass.test.ts}`, `packages/render/src/atmosphere/{atmosphere.wgsl,lut.wgsl,pass.ts,pass.test.ts}`, `packages/render/src/noctilucent-clouds/{noctilucent-clouds.wgsl,pass.ts,pass.test.ts}`, `docs/log/2026-12-09-perf-736-render-water-sky-atmo-postpolish-metal3.md`

## Summary

Audited all four core post-polish engine passes on live Apple Metal 3 hardware (`adapter: apple / metal-3`, `hasF16: true`, `hasTs: true`, `errors: []`, headless Chrome WebGPU with isolated Chromium harnesses `xray-core4-r1.mts` and `xray-core4-r2.mts`) with `K >= 36` interleaved `ABBA` GPU timestamp rounds (`rgba16float` parity measured against live shader and `f32` fallback).

1. **All four `.wgsl` suites remain Pareto-optimal on Metal 3 (`0` `.wgsl` edits):**
   - Already-landed optimizations (`#3220`, `#3221`, `#3480`, `#3504`, `#3506`) keep every tested shader transform (`exp2`, ALU hoist, `f16` promotions, early gating, ray unnormalization, draw ordering) strictly `< 5%` (`-3.91%` to `+0.62%` IQM) at `>= 99.99% <= 1e-3` parity, or regress parity (`99.30%` on `water` `oct_fma` `coastal` below the `99.99%` bar). Per the `>= 5%` Metal 3 win + `>= 99.99% <= 1e-3` parity bar, **no `.wgsl` edits were kept**.
2. **`pass.ts` host-side hygiene & guard fixes (`4` `pass.ts` files):**
   - `packages/render/src/noctilucent-clouds/pass.ts`: Resolved `sharedColorPass` and standalone `beginRenderPass` availability BEFORE calling `device.queue.writeBuffer` and `device.createBindGroup`, and gated coalescing on `Boolean(shared?.encoder && sharedPipe)` so partial `sharedColorPass` objects lacking `.encoder` safely fall back to standalone `beginRenderPass` or skip without GPU uploads.
   - `packages/render/src/atmosphere/pass.ts`: Guarded `!ctx?.frameUniforms || !ctx.colorView || !ctx.depthView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function' || !ctx.ring || !ctx.view` at `encode()` entry BEFORE `#rebuildLutsIfNeeded()`, `blendParamsBuffer` uploads, `createBindGroup()`, and main uniform writes.
   - `packages/render/src/sky/pass.ts`: Moved `!ctx.frameUniforms` and `(!canCoalesce && !canStandalone)` validation ahead of `device.createBindGroup()` and `device.queue.writeBuffer(paramsBuffer, ...)`, required `shared?.encoder && shared.hasDepth` before coalescing (`sharedColorPass` missing `.encoder` now falls back cleanly to standalone `beginRenderPass`), and allowed `#getSpecializedPipeline()` to fall back cleanly to precompiled pipelines on async-only devices (`createRenderPipelineAsync` without synchronous `createRenderPipeline`).
   - `packages/render/src/water/pass.ts`: Required `sharedObj?.encoder` before coalescing both lit water and underwater overlay draws, required `typeof ctx.encoder.beginRenderPass === 'function'` on standalone fallback, skipped non-reused `#prepareFrame()` GPU uploads when neither coalesced nor standalone encoding is possible, and deferred underwater bind-group creation and `#underwaterBuffer` writes until `(canCoalesceUw || canDrawStandalone)` holds.
3. **Additive unit tests (`3` updated `*pass*.test.ts` + new `sky/pass.test.ts`, `0` removed/relaxed `expect(`):**
   - Added node unit tests covering missing `frameUniforms`/`colorView`/`depthView`/`encoder.beginRenderPass` zero-upload guards, `sharedColorPass` missing `.encoder` fallback/skip behavior, and `SkyPass` async-only device pipeline fallback.

## Metal 3 Measurements

Adapter reported by both harnesses (`xray-core4-r1.json`, `xray-core4-r2.json`):
`vendor: "apple"`, `architecture: "metal-3"`, `hasF16: true`, `hasTs: true`, `errors: []`, `maxTextureDimension2D: "8192"`, `maxComputeWorkgroupStorageSize: "16384"`, `maxComputeInvocationsPerWorkgroup: "256"`.

### Round 1 X-Ray (`2560x1440`, `xray-core4-r1.json`)

| Pass / View | Variant | Live IQM (ms) | Test IQM (ms) | dIqm% | dP50% | pairMed% | Parity `<= 1e-3` vsLive | `maxAbs` (nans) | Decision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `noctilucent` (`1440p`) | `self` | 0.04582 | 0.04586 | +0.09% | +0.15% | +0.04% | — | — | Baseline noise `~0.1%` |
| `noctilucent` (`1440p`) | `x_noop` | 0.04587 | 0.00987 | -78.48% | -78.47% | -78.47% | — | — | Body share `78.5%` |
| `noctilucent` (`1440p`) | `c_f16_env` | 0.06280 | 0.06118 | -2.58% | -3.94% | -2.56% | 99.99585% (`gt1e3: 153`) | 0.001465 (`0`) | Pareto (`< 5%`), skip `.wgsl` |
| `sky` (`high_strat`) | `self` | 0.18869 | 0.18655 | -1.13% | -0.04% | 0.00% | — | — | Baseline (`stratLimb` on) |
| `sky` (`high_strat`) | `x_noop` | 0.11762 | 0.08640 | -26.54% | -40.65% | -26.84% | — | — | X-Ray upper bound |
| `sky` (`high_strat`) | `x_no_stars` | 0.18087 | 0.17062 | -5.67% | -5.94% | -3.19% | — | — | Star hash cost `~5.7%` |
| `sky` (`high_strat`) | `x_no_strat` | 0.18879 | 0.19263 | +2.03% | -0.16% | -0.23% | — | — | `#3506` neutral on Metal 3 |
| `sky` (`high_strat`) | `c_disjoint` | 0.18835 | 0.18848 | +0.07% | +0.37% | +0.41% | 100.00% (`0`) | 0.000122 (`0`) | Pareto, skip `.wgsl` |
| `sky` (`high_strat`) | `c_star_last` | 0.18600 | 0.18662 | +0.33% | +0.36% | +0.85% | 100.00% (`0`) | 0.000122 (`0`) | Pareto, skip `.wgsl` |
| `sky` (`night`) | `self` | 0.16470 | 0.16032 | -2.66% | -0.12% | -0.65% | — | — | Baseline |
| `sky` (`night`) | `x_noop` | 0.10764 | 0.07587 | -29.52% | -41.67% | -26.26% | — | — | X-Ray upper bound |
| `sky` (`night`) | `x_no_stars` | 0.14459 | 0.13466 | -6.87% | -9.02% | -5.58% | — | — | Star hash cost `~6.9%` |
| `sky` (`night`) | `c_disjoint` | 0.17722 | 0.17787 | +0.37% | +0.60% | +0.19% | 100.00% (`0`) | 0.000488 (`0`) | Pareto, skip `.wgsl` |
| `sky` (`night`) | `c_star_last` | 0.18536 | 0.18650 | +0.62% | +0.93% | +0.69% | 100.00% (`0`) | 0.000488 (`0`) | Pareto, skip `.wgsl` |
| `atmosphere` (`inside`) | `self` | 0.24339 | 0.24072 | -1.10% | -0.05% | 0.00% | — | — | Baseline (`mode=1`) |
| `atmosphere` (`inside`) | `x_noop` | 0.14151 | 0.11236 | -20.60% | -33.12% | -21.13% | — | — | Pass/ROP dominated |
| `atmosphere` (`inside`) | `c_opt` (`exp2`) | 0.23619 | 0.23531 | -0.37% | +9.03% | +0.18% | 100.00% (`0`) | 0.000061 (`0`) | Pareto (`< 5%`), skip `.wgsl` |
| `atmosphere` (`vacuum`) | `self` | 0.43850 | 0.43874 | +0.05% | +0.10% | -0.02% | — | — | Baseline (`mode=2`) |
| `atmosphere` (`vacuum`) | `x_no_farlight` | 0.34004 | 0.29162 | -14.24% | -23.05% | -14.49% | — | — | Far-light share |
| `atmosphere` (`vacuum`) | `c_opt` (`exp2`) | 0.43858 | 0.43817 | -0.09% | -0.10% | -0.04% | 100.00% (`0`) | 0.000000 (`0`) | Pareto (`< 5%`), skip `.wgsl` |
| `water` (`coastal`, `2` draws/`24` inst) | `self` | 0.38792 | 0.38793 | 0.00% | -0.03% | +0.04% | — | — | Baseline (`1,688,020` px) |
| `water` (`coastal`) | `x_noop_fs` | 0.38761 | 0.05981 | -84.57% | -84.58% | -84.41% | — | — | FS dominates `84.6%` |
| `water` (`coastal`) | `x_no_detail` / `refl` / `refract` / `spec` | — | — | -19.58% / -17.44% / -13.34% / -9.25% | — | — | — | — | Balanced texture-fetch profile |
| `water` (`coastal`) | `c_opt1` / `c_opt2` | 0.38824 / 0.38737 | 0.38647 / 0.38631 | -0.46% / -0.27% | -0.53% / -0.27% | -0.43% / -0.12% | 100.00% (`0`) | 0.000977 (`0`) | Pareto (`< 5%`) |
| `water` (`fly`, `1` draw/`10` inst) | `self` | 0.23244 | 0.23234 | -0.04% | -1.21% | -0.28% | — | — | Baseline (`1,163,213` px) |
| `water` (`fly`) | `x_noop_fs` | 0.19768 | 0.02266 | -88.54% | -88.56% | -88.42% | — | — | FS dominates `88.5%` |
| `water` (`fly`) | `c_opt1` / `c_opt2` | 0.19738 / 0.22721 | 0.19783 / 0.22689 | +0.23% / -0.14% | +0.16% / -1.16% | +0.35% / +0.23% | 100.00% (`0`) | 0.000488 (`0`) | Pareto (`< 5%`) |

### Round 2 Ablations (`1440p` & `1080p`, `xray-core4-r2.json`)

| Pass / Config | Variant | Live IQM (ms) | Test IQM (ms) | dIqm% | pairMed% | Parity `<= 1e-3` vsLive | `maxAbs` (nans) | Decision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `water` `2560x1440_coastal` | `clean_f16` | 0.38882 | 0.39021 | +0.36% | +0.38% | 100.00% (`0`) | 0.000977 (`0`) | Skip (`< 5%`) |
| `water` `2560x1440_fly` | `clean_f16` | 0.23229 | 0.22753 | -2.05% | -1.77% | 100.00% (`0`) | 0.000977 (`0`) | Skip (`< 5%`) |
| `water` `2560x1440_river` | `clean_f16` | 0.42667 | 0.42785 | +0.28% | +0.32% | 100.00% (`0`) | 0.000977 (`0`) | Skip (`< 5%`) |
| `water` `1920x1080_coastal` | `clean_f16` | 0.25406 | 0.25350 | -0.22% | -0.18% | 100.00% (`0`) | 0.000977 (`0`) | Skip (`< 5%`) |
| `water` `1920x1080_fly` | `clean_f16` | 0.17492 | 0.17179 | -1.79% | -1.86% | 100.00% (`0`) | 0.000977 (`0`) | Skip (`< 5%`) |
| `water` `1920x1080_river` | `clean_f16` | 0.27183 | 0.27330 | +0.54% | +0.62% | 100.00% (`0`) | 0.000977 (`0`) | Skip (`< 5%`) |
| `water` `2560x1440_coastal` | `oct_fma` | 0.38943 | 0.38627 | -0.81% | -0.78% | 99.303006% (`25694`) | 0.023438 (`0`) | Reject (parity `< 99.99%` & `< 5%`) |
| `water` `2560x1440_fly` | `oct_fma` | 0.23603 | 0.22681 | -3.91% | -4.04% | 99.99216% (`289`) | 0.011322 (`0`) | Skip (`< 5%` & fails on `coastal`) |
| `water` `2560x1440_river` | `oct_fma` | 0.42638 | 0.42515 | -0.29% | -0.26% | 99.977512% (`829`) | 0.005371 (`0`) | Reject (parity `< 99.99%` & `< 5%`) |
| `water` `1920x1080_coastal` | `oct_fma` | 0.25350 | 0.25183 | -0.66% | -0.79% | 99.29456% (`14628`) | 0.023926 (`0`) | Reject (parity `< 99.99%` & `< 5%`) |
| `water` `1920x1080_fly` | `oct_fma` | 0.17585 | 0.17139 | -2.54% | -2.07% | 99.991464% (`177`) | 0.012695 (`0`) | Skip (`< 5%`) |
| `water` `1920x1080_river` | `oct_fma` | 0.27160 | 0.27012 | -0.54% | -0.46% | 99.976128% (`495`) | 0.005859 (`0`) | Reject (parity `< 99.99%` & `< 5%`) |
| `atmosphere` `2560x1440_vacuum` | `vac_unnorm` (`f16`) | 0.27420 | 0.27319 | -0.37% | -0.44% | 100.00% (`0`) | 0.000061 (`0`) | Skip (`< 5%`) |
| `atmosphere` `2560x1440_vacuum` | `vac_unnorm_f32` | 0.28373 | 0.28233 | -0.49% | -0.47% | vsF32: 100.00% (`0`) | 0.000061 (`0`) | Skip (`< 5%`) |

## Verification

- **Biome check:** `biome check --vcs-enabled=false` on all 8 touched `.ts` files -> `0` issues (`No fixes applied`).
- **Typecheck:** `tsc -p packages/render/tsconfig.json --noEmit` -> `0` errors.
- **Targeted node Vitest (`5` files):** `src/water/pass.test.ts` (`18/18`), `src/sky/pass.test.ts` (`3/3`), `src/sky/lifecycle.test.ts` (`7/7`), `src/atmosphere/pass.test.ts` (`4/4`), `src/noctilucent-clouds/pass.test.ts` (`6/6`) -> `5 passed (5)`, `38 passed (38)`.
- **Full `@arcward/render` node Vitest:** `280 passed (280)`, `1,767 passed (1,767)`.
- **Sequential `chromium-isolated --no-file-parallelism` WebGPU browser tests on Apple Metal 3 (`f16=true, sw=false`):**
  - `src/water/pass.browser.test.ts`: `5/5` passed (`3.28s`; `shallowRGB=144.3/203.0/194.4, deepRGB=21.6/64.6/92.7`)
  - `src/sky/pass.browser.test.ts`: `11/11` passed (`2.81s`; `great-night-128x72: 0.74%`, `tuned-night-128x72: 1.32%`)
  - `src/atmosphere/pass.browser.test.ts`: `7/7` passed (`7.69s`; `atmos-seam-128x72: 0.00%`)
  - `src/noctilucent-clouds/pass.browser.test.ts`: `2/2` passed (`7.09s`; `gpu.noctilucent-clouds 1080p high: p50 = 0.0324 ms, p95 = 0.1218 ms (n=6)`)
  - `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` passed (`4.52s`)
- **Repo checks:** `node --experimental-strip-types tools/check/src/cli.ts` (`17/17` PASS), `pnpm --filter @arcward/tool-check test` (`10 passed (10)`, `68 passed (68)`), `pnpm --filter @arcward/web build` (`2053` modules transformed, `built in 1.44s`).
