# Session Log: Phase-4 Metal 3 GPU Profiling & Pass Hygiene (`CanopySporesPass`, `CanyonShimmerPass`, `SaltMiragePass`, `SeaPhosphorPass`)

- **Date:** 2026-12-10
- **Tool / Model:** Antigravity (`gemini-flash-next`, `@render-taa` worker)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-spores-shimmer-mirage-phosphor-metal3`

## Summary

Profiled all four assigned atmosphere/overlay passes on Apple Metal 3 hardware (`hasF16: true`, `hasTs: true`, `gpuErrors: []`) via two ABBA diagnostic rounds (`xray-w56b-r1.mjs` and clock-locked `K=1`/`K=4` `xray-w56b-r2.mjs` at `1440p` and `1080p`, open & foreground-occluded, plus `rgba16float` parity `<= 1e-3` and pure-`f32` fallback verification), and implemented pass/safety hygiene fixes strictly inside `pass.ts` and `pass.test.ts` (`0` edits to any `placement.ts`, `*.wgsl`, `types.ts`, `index.ts`, `packages/core`, or `pnpm-lock.yaml`).

All four shaders already implement hardware reversed-Z `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, zero depth texture fetches, packed `f16` varyings (`shader-f16` with `f32` fallback), and `sharedColorPass` coalescing. Empirical Metal 3 profiling showed zero consistent `>= 5%` GPU speedups exist in any of the four `.wgsl` files (`0` `.wgsl` churn committed):

### Per-Pass Profiling & Hygiene Details

1. **`CanopySporesPass` (`packages/render/src/canopy-spores/`) — Pareto-Optimal (`0` `.wgsl` edits) + Pass Hygiene**
   - Scene load: `128` instances (`litPx = 4,929` @ `1080p open`, `8,777` @ `1440p open`, `4,607` `occ`).
   - Metal 3 ABBA (`[A,B,B,A] x 8`, `pairedMedPct`): R1 `trivFS` ceiling `-5.90% / -6.98% / -6.32% / -6.78%` (`~2-3 us` total ALU delta on `0.043 ms`), `optA_hoist_f32` `+2.25% / +3.30% / +0.92% / +3.11%`, `optB_hoist_f16` `+3.03% / +2.33% / +2.59% / +2.68%`; R2 clock-locked `trivFS` `-5.37% / -5.49% / -1.85% / -5.06%` (`1080p K=4 -0.24%`), `opt_exp2` `+0.39% / -0.19% / -1.32% / -0.15%` (`K=4 -2.41%`, `100% <= 1e-3`). Kept baseline `.wgsl`.
   - Hygiene (`pass.ts`, `pass.test.ts`): added `!hasShared && typeof ctx.encoder.beginRenderPass !== 'function'` guard before buffer writes, upgraded both `sharedColorPass` and standalone `applySharedColorViewport` calls to 5-arg `(..., targetW, targetH, ctx.width, ctx.height)`, wrapped `rp?.end()` in nested `try/finally` view cleanup, and added standalone dynres / missing `beginRenderPass` / throwing `end()` unit coverage.

2. **`CanyonShimmerPass` (`packages/render/src/canyon-shimmer/`) — Pareto-Optimal (`0` `.wgsl` edits) + Pass Hygiene**
   - Scene load: `64` veils (`litPx = 411,962` @ `1080p open`, `731,668` @ `1440p open`, `365,238` `occ`).
   - Metal 3 ABBA: 100% TBDR `rgba16float` fill/ROP-blend-bound (`trivFS` R1 `+0.15% / -0.16% / +0.03% / -0.71%`; `optA_hoist_f16` `+0.13% / -0.03% / -0.15% / -0.16%` @ `99.9855%`; R2 clock-locked `trivFS` `+1.76% / +0.20% / -2.68% / -1.70%`, `1080p K=4 -3.56%`). Kept baseline `.wgsl`.
   - Hygiene (`pass.ts`, `pass.test.ts`): added `!hasShared && typeof ctx.encoder.beginRenderPass !== 'function'` guard before buffer writes, upgraded both coalesced & standalone `applySharedColorViewport` calls to 5-arg `(..., targetW, targetH, ctx.width, ctx.height)`, wrapped `rp?.end()` in nested `try/finally` view cleanup, and added standalone dynres / guard / `end()`-throw tests.

3. **`SaltMiragePass` (`packages/render/src/salt-mirage/`) — Pareto-Optimal (`0` `.wgsl` edits) + Pass Hygiene**
   - Scene load: `64` pools (`litPx = 639,266` @ `1080p open`, `1,136,607` @ `1440p open`, `452,355` `occ`).
   - Metal 3 ABBA: 100% TBDR `rgba16float` fill/ROP-blend-bound (`trivFS` R1 `+0.01% / +0.09% / +0.12% / -0.63%`, R2 `-1.83% / +0.17% / +1.44% / -0.49%`, `K=4 -0.20%`; `optA_noDiscard` R1 `-0.18% / 0.00% / +0.16% / +0.10%` & R2 `-0.37% / +0.68% / +3.12% / +0.06%` at `100% maxAbs=0`; `optC_hoist_f16` `+1.97%..+0.02%` at `99.7402%`). Kept baseline `.wgsl`.
   - Hygiene (`pass.ts`, `pass.test.ts`): enabled `shared.hasDepth || shared.hasReadOnlyDepth` coalescing, guarded `!hasShared && typeof ctx.encoder.beginRenderPass !== 'function'` before `writeBuffer`, cleared `#colorAttachment.view`/`#depthAttachment.view` in `#destroyResources()`, and added read-only-depth coalescing + `beginRenderPass` guard tests.

4. **`SeaPhosphorPass` (`packages/render/src/sea-phosphor/`) — Pareto-Optimal (`0` `.wgsl` edits) + Pass Hygiene**
   - Scene load: `159` instances (`litPx = 170,650` @ `1080p open`, `303,351` @ `1440p open`, `138,797` `occ`).
   - Metal 3 ABBA: R1 `trivFS` `-1.04% / +0.22% / -1.20% / -1.92%`, `optA_noDiscard` `+0.07% / +0.85% / +0.07% / -0.02%` (`100% maxAbs=0`), `optB_hoist_noDisc_f32` `+1.17% / +0.04% / -0.54% / +0.08%` (`99.9534%`), `optC_hoist_noDisc_f16` `+0.16% / -0.15% / +0.15% / -0.24%` (`99.5925%`); R2 `trivFS` `+0.18% / -1.72% / -0.88% / -2.74%` (`1080p K=4 -5.88%`), `opt_noDiscard` `-0.19% / +1.03% / -0.74% / +0.19%` (`K=4 -2.12%`, `100% maxAbs=0`). Kept baseline `.wgsl`.
   - Hygiene (`pass.ts`, `pass.test.ts`): added `!ctx?.view || !ctx.colorView || !ctx.depthView || !ctx.frameUniforms || !ctx.encoder` guard before reading `ctx.width`/`absS(ctx.view)`, guarded `typeof device.features?.has === 'function'` and `typeof device.createRenderPipelineAsync === 'function'` + `try/catch` `safeDestroy`, narrowed BGL binding `0` (`frame`) visibility to `SHADER_STAGE_VERTEX`, enabled `shared.hasDepth || shared.hasReadOnlyDepth` coalescing + `!canCoalesce && typeof ctx.encoder.beginRenderPass !== 'function'` guard before `writeBuffer`, cleared attachment views / `#scratch.cacheValid` / `stats` in `destroy()`, and added unit tests covering all guards.

## Verification

### WebGPU Browser Suite (`chromium-isolated` on Apple Metal 3, `f16=true, sw=false`)
- `src/canopy-spores/pass.browser.test.ts`: `3/3` PASS (`f16=true, coalesced=true, spores=128, cacheHit=true, probes=0, software=false: normalised=0.0356 ms/frame`)
- `src/canyon-shimmer/pass.browser.test.ts`: `3/3` PASS (`f16=true, coalesced=true, veils=64, cacheHit=true, probes=0, software=false: normalised=0.0350 ms/frame`)
- `src/salt-mirage/pass.browser.test.ts`: `2/2` PASS (`f16=true, sw=false, drawn=64, calls=1: p50 = 0.1063 ms, p95 = 0.1195 ms (n=6)`)
- `src/sea-phosphor/pass.browser.test.ts`: `3/3` PASS (`f16=true, sw=false, drawn=159, calls=1: p50=0.0964 ms p95=0.3427 ms (n=16)`)
- `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS

### Final Off-GPU Verification (re-run on committed files + this log)
- `biome check` across `canopy-spores`, `canyon-shimmer`, `salt-mirage`, `sea-phosphor`, and this log
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`
- `pnpm --filter @arcward/render exec vitest run --project node src/canopy-spores src/canyon-shimmer src/salt-mirage src/sea-phosphor` (`4/4` files, `22/22` tests)
- `node tools/check/src/cli.ts` (`17/17` repo checks)
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web run build`
- `#8544` IP lexical scan across all 4 pass dirs + this log (`IP_CLEAN=0`)
- `git fetch origin main && git merge-tree --write-tree origin/main HEAD` (`0` conflicts)
