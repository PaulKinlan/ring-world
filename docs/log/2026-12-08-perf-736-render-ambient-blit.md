# 2026-12-08 — Perf #736: Eliminate `1.73 ms` `r8unorm` render-pass blit in `AmbientPass` on Apple Metal 3

- **Agent:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Issue:** `Refs #736` (100% disjoint from open PR #766 which owns `ambient/*.wgsl`; branched off `origin/main` after PR #720 merged)
- **Branch:** `antigravity/perf-736-render-ambient-blit`

## Root cause

In `AmbientPass.encode()`, unpacking `.x` visibility from the half-res `r32uint` history texture into the `r8unorm` `ambient` target opened a separate fullscreen `GPURenderPass` (`AMBIENT_BLIT_WGSL`) immediately after the `ambient gtao+denoise` compute pass. On Apple Metal 3, that `ComputePass -> RenderPass` TBDR synchronization + tile-binning transition alone cost **`1.727 ms` p50 / `1.847 ms` p95** at `2560×1440` (`1280×720` half-res) — **58%** of the entire `2.976 / 3.218 ms` `AmbientPass` GPU cost!

## What changed

1. **`packages/render/src/ambient/pass.ts`:**
   - Added `AMBIENT_PACK_R8_WGSL` (`csPackR8`), which packs 4 horizontal `r8unorm` AO bytes per thread into one `u32` inside the **same** `ambient gtao+denoise` `GPUComputePassEncoder` into a 256-byte-aligned staging buffer (`#r8StageBuf`), followed by a single zero-allocation `ctx.encoder.copyBufferToTexture` into `ctx.targets.textures.ambient` (or `ext.ambientTexture` / `#fallbackAmbientTex`) whenever `COPY_DST` is supported (`HifiTargets` always creates `ambient` with `COPY_DST`).
   - Preserved the existing `AMBIENT_BLIT_WGSL` render-pass path as an automatic fallback when a caller provides only a `GPUTextureView` without `COPY_DST` texture access (100% backward-compatible with mock/legacy callers).
   - Pre-allocated `#computePassDesc`, `#copySrc`, `#copyDst`, `#copySize` for zero steady-state JS heap allocations, tracked `#r8StageBuf` in `stats.vramBytes` with full cleanup on laptop-tier downgrade (`#destroyTargets()`) and `destroy()`, and guarded `init()` buffer allocations against partial-init leaks.
2. **`packages/render/src/ambient/workbench.ts`:**
   - Added `GPUTextureUsage.COPY_DST` on `ambientTex` and passed `textures: { ambient: ambientTex }` on `targets` (matching real `HifiTargets` in `frame/hifi-targets.ts`).
3. **`packages/render/src/ambient/pass.browser.test.ts`:**
   - Added compilation check for `AMBIENT_PACK_R8_WGSL` and an end-to-end WebGPU regression test on non-multiple-of-4 half-res width (`162×100 -> 81×50`, exercising trailing-lane packing & 256-byte `bytesPerRow` alignment) verifying `0` render passes, `6` `copyBufferToTexture` copies, and `<= 1/255` byte-level agreement against the fallback render-pass blit.

## Real Apple Metal 3 GPU measurements

Measured with `node tools/bench/gpu-checks/render-ambient.ts --headless --no-shots --seconds=2` on macOS arm64, Chromium `159.0.8154.6`, adapter `apple · metal-3`, `0` console/page errors:

| Run | Metric | Before p50 / p95 ms | After p50 / p95 ms | Delta |
| --- | --- | ---: | ---: | ---: |
| `hero-1440p-orbit` (2560×1440, half-res 1280×720) | `gpu.ambient` total | `2.976 / 3.218` | **`0.867 / 1.678`** | **-70.9% p50 / -47.9% p95** |
| `hero-1440p-orbit` (1280×720) | `r8unorm` render-pass blit | `1.727 / 1.847` | **`0.000 / 0.000`** | **-100% (eliminated)** |
| `hero-1080p-orbit` (1920×1080, half-res 960×540) | `gpu.ambient` total | `1.125 / 1.901` | **`0.812 / 0.845`** | **-27.8% p50 / -55.5% p95** |
| `laptop-1080p-bypass` | `gpu.ambient` | `0.000 / 0.000` | `0.000 / 0.000` | Bypass preserved |

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render run typecheck`: PASS
- `pnpm --filter @arcward/render run lint`: PASS (`318` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/ambient/`: **3/3** files, **13/13** tests PASS
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ambient/pass.browser.test.ts`: **1/1** file, **7/7** WebGPU tests PASS (`174 ms`)
