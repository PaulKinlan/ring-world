# Session Log: WebGPU `#4798` Extension Negotiation, `TRANSIENT_ATTACHMENT` & Immediates Probe

- **Date:** 2026-12-10
- **Author:** `[antigravity auto]` (`render-terrain`)
- **Branch:** `antigravity/feat-4798-webgpu-transient-caps` (from `origin/main`)
- **Scope:** `Refs #4798` (`docs/design/38-chrome-capabilities.md` §3) — Progressive WebGPU feature negotiation (`texture-compression-astc`, `uniform-buffer-standard-layout`, `texture-formats-tier1/2`), live `GPUTextureUsage.TRANSIENT_ATTACHMENT` (`0x20`) probing & production wiring, `Immediates` probe, and bounded `obs.event('gpu')` telemetry (100% disjoint from `resolve/` and `post/bloom.ts`).

## Exhaustive Render Target Audit (`100` `createTexture` calls across `packages/render/src/`)

- **Eligible & Wired for `GPUTextureUsage.TRANSIENT_ATTACHMENT` (`0x20`):**
  - **`packages/render/src/trees/impostors.ts:412` (`impostor bake depth`):** `1024 × 256` `depth32float` (`1,048,576 B` = `1.0 MiB`), created strictly with `RENDER_ATTACHMENT` (never sampled or copied) and used exclusively with `depthLoadOp: 'clear'` + `depthStoreOp: 'discard'` (`impostors.ts:318-319`). Marking it `TRANSIENT_ATTACHMENT` on Chrome 146+ keeps it memoryless in Apple Silicon / mobile TBDR tile memory (`0 B` backing VRAM, `0 B` DRAM depth writeback) while degrading transparently to `RENDER_ATTACHMENT` everywhere else.
- **Verified Ineligible (Cross-Pass Sampled / Copied / Stored):**
  - `frame/targets.ts` (`SceneTargets.color`, `SceneTargets.depth`): sampled by `water`, `clouds`, `atmosphere-hifi`, `shadows`, `ambient`, `resolve`, `tonemap`, `post`, `capture` (`RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_SRC`).
  - `frame/hifi-targets.ts` (`normal`, `roughness`, `motion`, `ambient`, `waterDepth`, `history[0..1]`, `depthCopy`): all cross-pass `TEXTURE_BINDING` + `storeOp: 'store'`.
  - `frame/output.ts`: `RENDER_ATTACHMENT | COPY_SRC` (frame capture readback).
  - `shadows/cascade-part.ts`, `shadows/heightfield.ts`, `clouds/pass.ts`, `post/bloom.ts`: sampled/storage textures.

## Changes

- **`packages/render/src/device/capabilities.ts`:**
  - `OPTIONAL_EXTENSION_FEATURES` (`texture-compression-astc`, `uniform-buffer-standard-layout`, `texture-formats-tier1`, `texture-formats-tier2`) + `buildFeatureRequestAttempts()` preserving exact fallback priority (`full -> base+f16 -> base -> []`).
  - `probeTransientAttachment(device)` (per-device WeakMap-cached 1×1 `depth32float` validation-scope probe, zero-touch when `GPUTextureUsage.TRANSIENT_ATTACHMENT` is absent), `supportsTransientAttachment()`, `transientAttachmentUsage()`, `isTransientTextureUsage()`, and type-safe `createTransientRenderAttachment()` (omits `usage` so callers cannot mix sampling/copy flags).
  - `detectImmediatesSupport(adapter, device)` non-intrusively probing `maxImmediateSize` and `GPU{Render,Compute}PassEncoder.prototype.setImmediateData`.
  - `probeGpuCapabilities(adapter, device, transientAttachment)` and `selectPreferredCompressionFormat(device, prefer)`.
- **`packages/render/src/device/device.ts`:** Uses `buildFeatureRequestAttempts`, runs `probeTransientAttachment(device)` before `attachVramTracker(device)`, exposes `capabilities: GpuCapabilities` on `Gpu`, and records bounded low-cardinality extension fields (`extensions`, `transientAttachment`, `immediates`, `maxImmediateSize`) in `obs.event('gpu')`.
- **`packages/render/src/device/vram.ts`:** Updates `estimateTextureBytes()` to return `0 B` backing VRAM for `TRANSIENT_ATTACHMENT` textures so `mem.gpu.est` accurately reflects `-1.0 MiB` saved on `impostor bake depth` and any future transient targets.
- **`packages/render/src/trees/impostors.ts`:** Wires `transientAttachmentUsage(device)` on `impostor bake depth` (`1024 × 256` `depth32float`).
- **`packages/render/src/index.ts`:** Exports capability helpers and types.
- **Tests:** `packages/render/src/device/capabilities.test.ts` (Node), `packages/render/src/device/vram.test.ts` (transient zero-VRAM accounting), and `packages/render/src/device/capabilities.browser.test.ts` (real Apple Metal 3 hardware probe + zero-validation-error transient pass & `ImpostorAtlas` test).

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/device/capabilities.test.ts src/device/device.test.ts src/device/vram.test.ts src/trees/impostors.test.ts`: `4/4` files / `29/29` tests × 10 PASS (`1.68 s`, `0` flakes).
- Off-GPU `pnpm install --frozen-lockfile --prefer-offline && pnpm check --browser=none` (`47 s`):
  - `19/19` repo checks PASS.
  - `@arcward/render`: `lint` (`1,142` files), `typecheck`, `test:node` **`296/296` files / `2,103/2,103` tests** PASS.
  - `@arcward/web`: `lint`, `typecheck`, `build` (`0` `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings), `test:node` **`278/278` files / `1,567/1,567` tests** PASS.
- Live Apple Metal 3 `[gpu-lock]` `capabilities.browser.test.ts` + full `pnpm check`: queued behind `@light` (`PR #4803`).
