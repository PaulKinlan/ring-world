# Session Log: Phase-4 Metal 3 GPU Profiling & Hygiene (`CoastalSurfPass`, `BannerCloudsPass`, `LenticularCapsPass`, `WindRibbonsPass`)

- **Date:** 2026-12-09
- **Tool / Model:** Antigravity (`gemini-flash-next`, `@render-taa` worker)
- **Refs:** `#736`, `#2280`, `#8544`
- **Branch:** `antigravity/perf-736-render-coastal-banner-lenticular-wind-metal3`

## Summary

Completed hardware Apple Metal 3 GPU diagnostic X-ray ablation (`[A,B,B,A] x 8` paired runs at `1440p` and `1080p`, both open and occluded, `hasF16: true`, `gpuErrors: []`) plus pass/IP/test hygiene fixes across four assigned render passes, strictly inside `*.wgsl`, `pass.ts`, and `pass.test.ts` (zero edits to any `placement.ts`, `types.ts`, `index.ts`, `packages/core`, or `pnpm-lock.yaml`).

All four shaders already use reversed-Z `depthCompare: 'greater-equal'`, `depthWriteEnabled: false`, and `f16` packed varyings, and empirical Metal 3 testing confirmed none of the four has a consistent `>= 5%` GPU speedup available without violating parity or adding speculative shader churn (`0` `.wgsl` performance edits committed).

### Per-Pass Findings & Changes

1. **`CoastalSurfPass` (`packages/render/src/coastal-surf/`) — Pareto-Optimal (`0` `.wgsl` perf edits) + Hygiene/IP Fix**
   - Scene load: `60` anchors / `120` instances (`litPx = 591,155` @ `1440p open`, `478,983` `occ`; `332,525` @ `1080p open`, `269,417` `occ`).
   - Metal 3 ABBA (`xray-wave56-r1.mjs`..`r3`): `trivFS` ceiling `pairedMed` `+4.47%` (`1440p open`) / `-6.62%` (`1440p occ`, `p50 -0.53% / -7.68%`), `1080p -2.08% / -3.61%`; `optA` (`vsHoist + exp2 + fsEarly`) `-0.55% / -0.32% / -0.42% / +0.33%` (`99.9989..99.9998%` `rgba16float <= 1e-3`); `optB` (`optA + f16 FS`) `-0.27% / -0.53% / -0.20% / -0.07%` (`99.98..99.99%`). Kept baseline shader.
   - Fixes: scrubbed legacy `#8544` IP comment in `coastal-surf.wgsl` (`L83`); in `pass.ts`, guarded `shared?.encoder && shared.hasDepth`, upgraded 3-arg `applySharedColorViewport` to 5-arg `(..., targetW, targetH, ctx.width, ctx.height)`, added `typeof ctx.encoder.beginRenderPass !== 'function'` guard + missing 5-arg `applySharedColorViewport` on standalone fallback `rp`, and added standalone dynres / guard tests in `pass.test.ts`.

2. **`BannerCloudsPass` (`packages/render/src/banner-clouds/`) — Pareto-Optimal (`0` `.wgsl` edits) + Hygiene Fix**
   - Scene load: `24` visible instances (`litPx = 2,914,302` @ `1440p open`, `1,489,590` `occ`; `1,639,303` @ `1080p open`, `837,895` `occ`).
   - Metal 3 ABBA: 100% TBDR `rgba16float` blend-bound (`trivFS` `1440p` `p50 5.2745->5.2744 ms`, `0.00%` / `+0.01%`; `1080p` `-3.98% / -3.99%`); `optA` (`vsCull + fsEarly`) `+0.01%..+0.59%`; `optB` (`f16` FS) `-1.05% / -0.76% / -0.27% / -0.36%` (`99.9991..99.9998%`). Kept baseline shader.
   - Fixes: added `typeof ctx.encoder.beginRenderPass !== 'function'` guard on standalone fallback in `pass.ts`, plus unit coverage in `pass.test.ts`.

3. **`LenticularCapsPass` (`packages/render/src/lenticular-caps/`) — Pareto-Optimal (`0` `.wgsl` edits) + Hygiene Fix**
   - Scene load: `72` tiers / `24` peaks (`litPx = 1,862,074` @ `1440p open`, `818,360` `occ`; `1,047,465` @ `1080p open`, `460,360` `occ`).
   - Metal 3 ABBA (R2/R3): R2 `trivFS` `-22.60% / -9.36% / -11.75% / -0.12%`; `idx` (`49` unique verts) `-7.74%` (`1440p open`) / `-0.05%` / `-0.21%` / `-0.69%`; R3 `idx_lut` (`-0.50% / -0.60% / -5.30% / -0.28%`), `idx_rsqrt` (`-0.12% / -8.62% / -3.95% / -0.50%`), `idx_rsqrt_hoist` (`K=8 +3.71%..-6.17%`; real single-draw `K=1`: `+0.97% open / +1.98% occ` @ `1440p`, `+0.49% / -0.03%` @ `1080p`, `f32 +2.20% / -7.15% / -0.24% / +0.37%`). Kept baseline shader.
   - Fixes: in `pass.ts`, checked `shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth)`, upgraded 3-arg `applySharedColorViewport` to 5-arg, added `typeof ctx.encoder.beginRenderPass !== 'function'` guard + missing 5-arg `applySharedColorViewport` on standalone fallback `rp`, and added standalone dynres / guard tests in `pass.test.ts`.

4. **`WindRibbonsPass` (`packages/render/src/wind-ribbons/`) — Pareto-Optimal (`0` `.wgsl` edits) + Hygiene Fix**
   - Scene load: `91` visible instances with wind `(12, 4)` (`litPx = 18,164` @ `1440p open`, `11,445` `occ`; `10,235` @ `1080p open`, `6,428` `occ`).
   - Metal 3 ABBA (R1–R3): R1 `trivFS -0.03%..-0.17%`, `noDisc -0.02%..+0.80%`; R2 `strip_noDisc` (`72->26` verts, `0` `discard`) `-0.35% / -0.62% / -0.64% / -0.55%` (`100% maxAbs=0`); R3 `analyticStrip` (`8.3x` fewer `cylinderCamRelPos` calls + flat hoist) `-0.31% / -0.39% / -0.77% / -0.75%`. Kept baseline shader.
   - Fixes: in `pass.ts`, added `!ctx?.view || !ctx.colorView || !ctx.depthView || !ctx.frameUniforms || !ctx.encoder` guard before reading `ctx.view.h`, guarded `shared?.encoder && shared.hasDepth` and `typeof ctx.encoder.beginRenderPass !== 'function'`, added 5-arg `applySharedColorViewport` on standalone fallback `pass`, cleared `#colorAttachment.view` / `#depthAttachment.view` + `#usedF16` + `#recordSkip('uninitialized')` in `destroy()`, and added dynres / guard / `destroy()` tests in `pass.test.ts`.

## Verification

### WebGPU Browser Suite (`chromium-isolated` on Apple Metal 3, `f16=true, sw=false`)
Executed per file (`CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated <file>`) because passing all 5 files under `--no-file-parallelism` hit a Vitest 5.1 multi-file orchestrator `BroadcastChannel` 60s connect timeout after file 1 (`wind-ribbons` passed `2/2` in `195ms`, `p50=0.0150 ms p95=0.0150 ms` before `banner-clouds` failed to connect):
- `src/coastal-surf/pass.browser.test.ts`: `1/1` PASS (`warm frame CPU=0.045 ms`, `f16=true`, `instances=120`, `cacheHit=true`, `software=false`)
- `src/banner-clouds/pass.browser.test.ts`: `2/2` PASS (`raw=0.0450 ms, norm=0.0450 ms, factor=1.00, f16=true, cacheHit=true, probes=0, software=false`)
- `src/lenticular-caps/pass.browser.test.ts`: `1/1` PASS (`warm frame CPU=0.045 ms`, `f16=true`, `peaks=24`, `tiers=72`, `cacheHit=true`, `sw=false`, `cap=5 ms`)
- `src/wind-ribbons/pass.browser.test.ts`: `2/2` PASS (`gpu.wind-ribbons 1080p high`, `drawn=85`, `calls=1`, `n=4`, `p50=0.0859 ms p95=0.0861 ms`, `f16=true`, `sw=false`)
- `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS

### Final Off-GPU Checks (re-run cleanly after this log)
- `biome check` on owned pass directories + this log
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/coastal-surf src/banner-clouds src/lenticular-caps src/wind-ribbons`
- `node tools/check/src/cli.ts` (`17/17` guards)
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web run build`
- `#8544` IP lexical scan across all 4 pass directories + this log
- `git fetch origin main && git merge-tree --write-tree origin/main HEAD`
