# 2026-12-08 — M2 smooth volume render pass & workbench (`m2-digging-mesh`, `PR 2 of 2`, `Closes #516`)

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/m2-digging-pass` (staged cleanly on top of PR 1/2 `PR #507` `16301e5` with **zero edits** to any of `PR #507`'s 6 files; will merge `origin/main` after `PR #507` squash-merges before marking Ready)
- **Task spec:** `docs/tasks/m2-digging-mesh.md` (merged at `d690e44`, milestone M2, wave 10)
- **Tracking:** `Refs #516` while draft (switch body to `Closes #516` when marking Ready after `PR #507` lands; keep `needs-gpu-check` until `tools/bench/gpu-checks/m2-digging-mesh.ts` 1080p/1440p real-GPU timestamp report + inspected PNGs are committed)

## What is staged (zero overlap with `PR #507`)

- **`packages/render/src/digging/digging.wgsl`**: composed after `FRAME_UNIFORMS_WGSL`, `CYLINDER_MATH_WGSL`, `OCTAHEDRAL_WGSL`, `ambient-at.wgsl`, and `shadow-at.wgsl`.
  - Transforms packed 20-byte chunk-local vertices (`float32x3 localPos`, `snorm8x4 localNormal`, `uint32 packedMat`) via float64-derived camera-relative `(ds, du, h)` origins bent onto the inner cylinder with `cylinderCamRelPos` / `cylinderRotateNormal`.
  - Uses `worldMod` wrapped modulo `256 m` on CPU in float64 for triplanar procedural strata and grain (no UV stretching on vertical shaft walls, overhangs, or ceilings; zero jitter on great rings).
  - Styles vertices tagged with `DIG_FOUNDATION_FLAG` (`0x80`) as dark, low-roughness (`0.24`) structural foundation substrate with subtle recessed panel lines, smoothly blended across vertex boundaries.
  - Exposes both `fs` (lit HDR colour using `ambientAt` + `shadowAt` neutral hooks and optional uniform-control-flow `fwidth` voxel/16 m chunk-seam grid overlay) and `fsPrepass` (sharing `vs` for bit-identical reversed-Z `'equal'` depth, octahedral normal + roughness + opaque terrain flag `1 / 255`, and unjittered static motion matching `terrain/pass.ts`).
- **`packages/render/src/digging/pass.ts`**: auto-discovered `FrameHookPass` gated behind `export const flag = 'digging'` at `DIGGING_PASS_ORDER = PASS_ORDER.terrain + 5` (`205`).
  - Reads terrain material linear albedo/roughness directly from `@arcward/content` `materials`.
  - Queues pre-meshed or raw padded density chunks (`enqueueChunk`, `enqueueDensityChunk`, `removeChunk`, `clearChunks`), draining nearest-to-camera first via partial selection bounded by `maxUploadsPerFrame` (default `4`) and `uploadSliceMs` (default `0.5 ms`), logging `digging.remesh.ms` (`obs.hist`) and `digging.uploads` (`obs.count`).
  - Participates in `PrepassPass` (`prepassKind = 'opaque'`) and automatically switches the lit colour draw to read-only `depthCompare: 'equal'` when `ctx.prepassRan` is `true`.
  - Single 32-byte-per-chunk `ChunkInstance` storage buffer (`MAX_CHUNKS = 256` default) uploaded once per non-empty frame; zero GPU work when no edited chunks are resident; idempotent `destroy()` frees every GPU resource.
- **`packages/render/src/digging/pass.browser.test.ts`**: 4 WebGPU browser integration tests covering flag-gated auto-discovery, zero-error WGSL compilation (`vs`/`fs`/`fsPrepass`), carved crater + horizontal overhang tunnel draw, HiFi `PrepassPass` depth-`equal` agreement (`0` pixels differing `> 1` LSB), foundation darkening vs rock, bounded per-frame upload draining (`4 + 2`) and removal, great-ring (`9.6e11 m`) `s = 0` wrap seam and half-ring precision parity, and 64-chunk warm frame CPU budget.
- **`packages/render/workbench/digging.html` & `packages/render/src/digging/workbench.ts`**: standalone interactive workbench with flat/slope/cliff/`64`-chunk stress scenes, spherical carve/fill/flatten brush stamps, foundation flag toggle, seam-grid inspection overlay toggle, `LOD 1 (2×)` subsample toggle, orbit/zoom controls, and live chunk/pool/remesh stats readout.
- **`apps/web/src/flags/digging.ts`**: registers `?flags=digging` (zero runtime impact when off).

## Local verification

- `pnpm exec biome check packages/render/src/digging/ apps/web/src/flags/digging.ts` — 0 errors, 0 warnings.
- `pnpm --filter @arcward/render typecheck` — pass.
- `pnpm --filter @arcward/web typecheck` — pass.
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- Headless Apple Metal 3 Chromium (`pnpm --filter @arcward/render exec vitest run src/digging/pass.browser.test.ts`) — **1/1 file, 4/4 tests PASS (`316 ms`)**:
  - `[m2-digging-mesh] 64-chunk warm frame CPU median 0.035 ms (max 0.175 ms)` vs `0.5 ms` CPU encode budget.

## Remaining for real-GPU follow-up (`needs-gpu-check`)

- `tools/bench/gpu-checks/m2-digging-mesh.ts` timed `1920×1080` (`laptop`, `<= 0.8 ms` p95) and `2560×1440` (`hero`, `<= 1.2 ms` p95) GPU pass report plus inspected PNGs (crater rim seam join, inside overhang tunnel, exposed foundation floor, far `lod: 1` excavation view, and seam-grid overlay).
- Live worker streaming connection once `m2-digging-volume` (`#515` / `PR #509`), `sim-digging`, and the cross-LOD `TerrainPass` cutout mask seam land.
