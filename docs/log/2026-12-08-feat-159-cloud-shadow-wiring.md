# 2026-12-08: Decoupled `CloudsPass` -> `ShadowResources` and `frame.cloudShadow` wiring (`Refs #159`)

- **Agent:** `[antigravity hydrogen-l-tf-xhigh]` (`worldgen-terrain`)
- **Ref:** `#159` (`render-clouds` follow-up after `PR #366`)
- **Branch:** `antigravity/feat-159-cloud-shadow-wiring`

## What changed

- **`packages/render/src/frame/hifi-hooks.ts`:**
  - Added optional lifecycle hooks `prepareFrameUniforms?(ring, view, timeS, quality, inputs)` and `prepareShadows?(ctx)` on `FrameHookPass` so passes ordered after opaque/lit geometry (`clouds` at order `310` vs `terrain` `200`, `trees` `220`, `groundcover` `240`, `water` `280`) can publish `FrameUniforms` inputs ahead of upload and run compute shadow prep ahead of the ordered render loop without cross-pass direct imports or `packages/core` edits.
- **`packages/render/src/frame/renderer.ts`:**
  - Cleared `ui.cloudShadow = undefined` before `this.uniforms.write(ui)` and invoked `p.prepareFrameUniforms(...)` across active passes when a `ring` is present (with `#dropPass(..., 'prepareFrameUniforms')` isolation and index adjustment).
  - Inside `if (ring)` before the ordered `passes` loop, invoked any pass's `prepareShadows(ctx)` timed into the same `timer.beginSegment(i)` pass index as its later `encode(ctx)` (`gpu.clouds`), with `timer.abort()` + `#dropPass(..., 'prepareShadows')` on failure.
- **`packages/render/src/clouds/shadowmap.ts`:**
  - Added `smoothstep(su.bounds.w * 0.6, CLOUD_SHADOW_EDGE_FADE, edge)` border fade to `1.0` on channel `.x` (transmittance) in `CLOUD_SHADOW_COMPUTE_WGSL` while leaving `.y` (optical depth) unmodified, ensuring `shadowLinear` `clamp-to-edge` returns neutral `1.0` beyond the `40 km` shadow extent without altering `shadows/shadow-sample.wgsl` or breaking neutral `1×1` test textures in `lit-wiring.browser.test.ts`.
  - Added `CloudShadowMap.targetSize(level: QualityLevel): number` honoring any constructor `size` override.
- **`packages/render/src/clouds/pass.ts`:**
  - Acquired a refcounted handle via `ShadowResources.acquire(device)` in `init` (replacing any prior handle safely) and cleared/released it cleanly (`setCloudShadow(null)` + `release()`) in `destroy()`.
  - Implemented `prepareFrameUniforms(...)` and `prepareShadows(ctx)` sharing `#isCloudActive`, `#resolveSunDir`, and `#prepareShadowStep` with `encode(ctx)`, publishing `inputs.cloudShadow` and `ShadowResources.setCloudShadow(shadow.view)` when active and `sunDir[2] >= CLOUD_SHADOW_MIN_SUN_Z`, and resetting both cleanly (`undefined` / `null`) otherwise.
  - Deduplicated shadow compute execution between `prepareShadows` and `encode` within the same `frameSeq` while preserving standalone `CloudsPass.encode()` execution (workbench / unit tests) and accumulating both CPU timings into `stats.lastEncodeCpuMs`.
- **`packages/render/src/clouds/pass.browser.test.ts`:**
  - Added an integration test verifying `CloudsPass` + `TerrainPass` inside `Renderer`: overcast clouds darken lit terrain on frame `0` (zero frame lag), `Renderer.setQuality('high')` resizes `CloudShadowMap` (`stats.shadowMapSize`) and updates `ShadowResources` cleanly with zero GPU validation errors, disabling `CloudsPass` restores bit-exact baseline terrain pixels (`restoredDiffs === 0`), and `Renderer.destroy()` releases `ShadowResources` cleanly (`destroyed === true`).

## Verification

- `pnpm exec biome check` on all 5 touched TS files: pass (`0` errors, `0` warnings)
- `pnpm turbo run typecheck lint`: **50/50 tasks passed** across 25 workspace packages (`3.039 s`)
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/web build`: pass (`359` modules transformed in `481 ms`)
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/ src/frame/ src/shadows/` (post-final-edit): **14/14 files, 107/107 tests passed (`2.73 s`)**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts src/shadows/lit-wiring.browser.test.ts src/frame/hifi.browser.test.ts src/frame/renderer.browser.test.ts` (post-final-edit): **4/4 files, 16/16 tests passed (`1.76 s`)**:
  - `src/clouds/pass.browser.test.ts`: **3/3 (`191 ms`, `shadowRelErr=0.16%`, `encodeMedianMs=0.010`, `0` WebGPU validation errors)**
  - `src/shadows/lit-wiring.browser.test.ts`: **3/3 (`132 ms`)**
  - `src/frame/hifi.browser.test.ts`: **4/4 (`422 ms`)**
  - `src/frame/renderer.browser.test.ts`: **6/6 (`181 ms`)**
