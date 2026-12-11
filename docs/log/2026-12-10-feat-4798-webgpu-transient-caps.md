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

## Live Apple Metal 3 Hardware Probe (`Chrome 159`, `apple · metal-3`)

Captured via `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/device/capabilities.browser.test.ts src/device/vram.browser.test.ts src/trees/pass.browser.test.ts` (`3/3` files / `14/14` tests PASS in `1.83 s`, `0` WebGPU validation errors):

- **Granted features (post-`#4803` merge):** `core-features-and-limits`, `rg11b10ufloat-renderable`, `shader-f16`, `subgroups`, `texture-compression-astc`, `texture-compression-bc`, `texture-formats-tier1`, `texture-formats-tier2`, `timestamp-query` (`compression: "bc+astc"`).
- **`GPUTextureUsage.TRANSIENT_ATTACHMENT` (`0x20`):** **`true`** (live-verified via `probeTransientAttachment`, zero validation errors on both a `64×64` `depth32float` `clear`/`discard` render pass and `ImpostorAtlas.create` + all `12/12` `trees/pass.browser.test.ts` tests; `vram.ts` accounts **`0 B`** backing VRAM vs `1,048,576 B` non-transient, saving **`-1.0 MiB`** on `impostor bake depth`).
- **`Immediates` probe:** `maxImmediateSize = 64` exposed in `device.limits`; `GPURenderPassEncoder.prototype.setImmediateData` and `GPUComputePassEncoder.prototype.setImmediateData` are not yet unflagged (`supported: false`), cleanly reported without false positives.
- **`uniform-buffer-standard-layout`:** Not separately advertised on this build (skipped with `0` extra `requestDevice` retries); `subgroups` and `subgroup-size-control` detected and recorded in `obs.event('gpu')` `extensions`.

## Verification

- `pnpm --filter @arcward/render exec vitest run --project node --repeats 10 src/device/capabilities.test.ts src/device/device.test.ts src/device/vram.test.ts src/trees/impostors.test.ts`: `4/4` files / `29/29` tests × 10 PASS (`1.68 s`, `0` flakes).
- Live Apple Metal 3 `[gpu-lock]` `capabilities.browser.test.ts`, `vram.browser.test.ts`, `trees/pass.browser.test.ts`: **`3/3` files / `14/14` tests PASS** (`1.83 s`, `0` validation errors).
- Full uncached `[gpu-lock]` `pnpm install --frozen-lockfile --prefer-offline && pnpm check` post-`#4803` (`8afa40e16`) merge (**`pnpm check passed on 41b554a6f in 35 s`**):
  - `19/19` repo checks PASS (`3.0 s`).
  - `@arcward/render`: `lint` (`1,146` files), `typecheck`, `test:node` **`298/298` files / `2,111/2,111` tests**, and **uncached real Apple Metal 3 `@arcward/render:test:browser` (`14.02 s`): `179 passed | 1 skipped (180)` files / `531 passed | 1 skipped (532)` tests PASS** (including `capabilities.browser.test.ts` `transientAttachment=true`, `trees/pass.browser.test.ts` `12/12`, and `resolve/seed.browser.test.ts` `subgroups=true`).
  - `@arcward/web`: `lint`, `typecheck`, `build`, `test:node` **`279/279` files / `1,574/1,574` tests** PASS.
