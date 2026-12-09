# 2026-12-09 — Sunlit Whitewater River-Rapids Foam & Braided-Delta Current Streaks (`?flags=river-rapids`)

- **Agent:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-render-river-rapids`
- **Flag & Order:** `?flags=river-rapids`, unused `PASS_ORDER.clouds + 59` (`369`, strictly after `lagoon-manta` `368` and strictly before `PASS_ORDER.resolve` `800`).

## What was built

Six self-contained files strictly inside `packages/render/src/river-rapids/**` (+ this log):

1. `packages/render/src/river-rapids/placement.ts`:
   - Auto-discovered behind `RIVER_RAPIDS_FLAG = 'river-rapids'` at unused `PASS_ORDER.clouds + 59` (`369`).
   - Wrap-safe `36 m` channel grid (`±12` cells = `432 m` radius, `low: 56` / `high: 128` max streaks) with warm-frame `0`-probe per-cell cache (`RiverRapidsCellCache`), injectable `RiverRapidsHeightSampler` (defaulting to tile-precision `syntheticHeightRaw`), and zero per-frame allocations.
   - Bank-flanked river & braided-delta channel detection (`-4.5 m <= h <= +1.2 m` with `>= 2` nearby land banks and `maxBankH >= +1.4 m`, strictly rejecting wide open oceans and dry upland plateaus) plus downstream channel-corridor tangent alignment.
   - Strict O'Neill Option B glass window-strip exclusion (`isRiverRapidsInOneillWindow`, handling both even `6` and odd `3` bands, `1.5%` margin checked at both cell center and jittered anchor).
   - Strict `0`-draw / `0`-`writeBuffer` fast-skips (`inactive`, `vacuum <= 0.02`, `wrecked`, `high-altitude > 1400 m`, `no-channels`, `zero-viewport`, `uninitialized`).
2. `packages/render/src/river-rapids/river-rapids.wgsl`:
   - Single instanced draw (`draw(6, visible)`), `shader-f16` (`rrf16`/`rrvec3`/`rrvec4`) + `f32` fallback, exact `cylinderCamRelPos(ds, du, waterZ, frame.cameraRing.z, frame.ring.x)`.
   - Algebraic downstream chevron V-wake ripples, braided longitudinal riffle-foam streaks, and sunlit aerated whitewater sparkle (zero `pow()`, zero fragment derivatives, all `smoothstep(lo < hi)`), premultiplied alpha blending with WCAG-calm HDR clamp (`<= 0.34`), and exact `0`-px `reducedMotion` freeze.
3. `packages/render/src/river-rapids/pass.ts`:
   - Coalesces directly into any depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback, zero-alloc `lightAtInto` & prebuilt quality options, stale `#initToken` guard, and clean `destroy()`.
4. `packages/render/src/river-rapids/pass.test.ts` & `pass.browser.test.ts`:
   - Full Node unit coverage (discovery at `369`, narrow channel vs open ocean vs dry upland discrimination, warm `0`-probe cache, wrap-safe `s = 0 / C` delta, O'Neill Option B window-strip exclusion for even `6` & odd `3` bands, `f16`/`f32`/`cylinderCamRelPos`/zero-`pow(` WGSL checks, HiFi-TAA `640×360` coalesced viewport + depthless fallback, `0` `writeBuffer` on fast-skip, mid-init `destroy()`).
   - Real Apple Metal 3 Chromium WebGPU verification (`0` GPU validation errors, `usedF16 === true`, sunlit whitewater foam streaks, warm `0`-probe cache hit, live downstream scroll vs exact `0`-px `reducedMotion` freeze across `+8 s`, open ocean / vacuum / wrecked / high-altitude / O'Neill Option B window-strip `0`-draw & `0`-RGB skips vs Land Strip active, reversed-Z `depth = 0.5` exact `0`-px occlusion, and `isSoftwareWebGpuAdapter`-guarded `1080p high` GPU `timestamp-query` budget).

## Verification & Measurements

- `pnpm exec biome check packages/render/src/river-rapids/`: 4 files checked, `0` issues.
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`: `0` errors.
- `node tools/check/src/cli.ts`: **16/16 checks passed** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml, no-aw-ui-hidden, ui-hygiene, content-manifest, test-hygiene`).
- `pnpm --filter @arcward/render exec vitest run --project node src/river-rapids/ src/frame/passes.test.ts`: **6/6 tests passed**.
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/river-rapids/pass.browser.test.ts` (real Apple Metal 3 Chromium WebGPU): **2/2 tests passed** (`252 ms`, `0` GPU validation errors, `f16=true`, `sw=false`).
  - `gpu.river-rapids 1080p high (f16=true, sw=false, drawn=12, calls=1)`: **`p50 = 0.0405 ms`** (`< 0.05 ms` real hardware budget!), **`p95 = 0.1497 ms`**, `n = 6`.
