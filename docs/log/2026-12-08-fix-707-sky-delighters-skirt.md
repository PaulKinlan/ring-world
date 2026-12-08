# 2026-12-08 — Fix re-init GPU leaks, stale bind groups, descriptor allocation, and NaN guards in `sky`, `sky-delighters`, and `horizon-skirt` (`#707`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh`), swarm worker `render-sky`
- **Issue:** `#707` (`Closes #707`)
- **Branch:** `antigravity/fix-707-sky-delighters-skirt` (from `origin/main` `3a05f43`)

## What was fixed

1. **`packages/render/src/sky/pass.ts` & `packages/render/src/sky/overview.ts`**
   - `SkyPass.init()` now calls `this.destroy()` before allocating new layouts, buffers, samplers, and stand-in overview textures so re-`init()` never leaks `#paramsBuffer` or retains a stale `#bindGroup` bound to the previous layout/buffer when stand-in dimensions match (`2048×64`).
   - `SkyPass.destroy()` clears `#color.view`, `#depth.view`, and cached `#overviewWidth` / `#overviewHeight` / `#overviewMaxMip`.
   - `SkyPass.encode()` guards non-positive/non-finite `ring.{radiusM,widthM,circumferenceM}`, non-finite `ctx.view.{ts0,s,u,h}`, and non-finite resolved `timeS` (`ctx.timeS ?? ctx.view.timeS`) before packing or uploading uniforms.
   - `prepareOverviewBand()` validates positive finite `data.width`, `data.height`, and `maxWidth` and sanitizes `data.rows[0..1]`, returning an empty `rowCount: 0` band immediately instead of hanging in `while (Math.ceil(data.width / factor) > maxWidth)` when `maxWidth <= 0` or `NaN`.
2. **`packages/render/src/sky-delighters/pass.ts` & `packages/render/src/sky-delighters/schedule.ts`**
   - `SkyDelightersPass.init()` calls `this.destroy()` first to free any prior `#paramsBuffer` and reset `#bindGroup`, tracks `#destroyed`, and clears `#ring`, `#sisters`, `#color.view`, and `#depth.view` inside `destroy()`.
   - Reuses pre-allocated `#color`, `#depth`, and `#passDesc` descriptors in `encode()` (zero per-frame descriptor allocations).
   - `encode()` guards `#destroyed`, valid finite `ring.{radiusM,widthM,circumferenceM}`, finite `ctx.view.{ts0,s,u,h}`, and finite `timeS` (`ctx.timeS ?? ctx.view.timeS`).
   - `computeNightGain()`, `evaluateMeteorsInto()`, `evaluateCoronaInto()`, and `evaluateArchStormsInto()` guard `NaN` / `±Infinity` / non-positive ring bounds (`sunDirLocal = Infinity`, `skyLight = NaN`, `ts0/s = NaN`).
3. **`packages/render/src/horizon-skirt/pass.ts` & `packages/render/src/horizon-skirt/geometry.ts`**
   - `OverviewSkirtPass.init()` calls `this.destroy()` first to tear down any prior `#uniformBuffer` and `#albedoTex` / `#heightsTex` textures and reset `#bindGroup`.
   - `OverviewSkirtPass.destroy()` clears `#ringKey`, `#overviewWidth`, `#overviewHeight`, `#overviewMaxMip`, `#colorAttachment.view`, and `#depthAttachment.view`.
   - `OverviewSkirtPass.encode()` skips invalid/non-finite rings and camera coordinates; `computeSkirtRange()` and `packSkirtUniforms()` sanitize non-finite/non-positive inputs via `finiteOr()`.

## Verification

- `pnpm --filter @arcward/render exec biome check src/sky src/sky-delighters src/horizon-skirt` — PASS (`27` files incl. `lifecycle.test.ts`, re-verified after log creation)
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/sky src/sky-delighters src/horizon-skirt` — PASS (`7/7` files, `33/33` tests in `297 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky/pass.browser.test.ts src/sky/artificial/artificial.browser.test.ts src/sky-delighters/pass.browser.test.ts src/horizon-skirt/pass.browser.test.ts` — PASS (`4/4` files, `15/15` tests in `1.87 s`; `great-night-128x72.json: 0.74%`, `tuned-night-128x72.json: 1.32%`, `great-ring precision diff: 0.03% / 0.00%`, `horizon-skirt encodeMedianMs=0.010`, `sky-delighters warm frame CPU median 0.080 ms`)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
