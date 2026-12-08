# 2026-12-08 — M2 smooth volume render pass & workbench (`m2-digging-mesh`, `PR 2 of 2`, `Closes #516`)

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/m2-digging-pass` (merged `origin/main` `d237585` after PR 1/2 `PR #507` squash-merged at `849be52`; resolved the 4 add/add squash conflicts strictly via `--theirs` so `PR #507`'s 6 files are untouched and this PR adds strictly 13 new files)
- **Task spec:** `docs/tasks/m2-digging-mesh.md` (merged at `d690e44`, milestone M2, wave 10)
- **Tracking:** `Closes #516` (PR 2/2; PR 1/2 `PR #507` merged at `849be52`; carries `needs-gpu-check` for active-clock p95 and live great-ring tunnel-walk shimmer check)

## What is staged (zero overlap with `PR #507`)

- **`packages/render/src/digging/digging.wgsl`**: composed after `FRAME_UNIFORMS_WGSL`, `CYLINDER_MATH_WGSL`, `OCTAHEDRAL_WGSL`, `ambient-at.wgsl`, and `shadow-at.wgsl`.
  - Transforms packed 20-byte chunk-local vertices (`float32x3 localPos`, `snorm8x4 localNormal`, `uint32 packedMat`) via float64-derived camera-relative `(ds, du, h)` origins bent onto the inner cylinder with `cylinderCamRelPos` / `cylinderRotateNormal`.
  - Uses `worldMod` wrapped modulo `256 m` on CPU in float64 for analytic rotated triplanar grain and strata (no UV stretching on vertical shaft walls, overhangs, or ceilings; zero jitter on great rings).
  - Styles vertices tagged with `DIG_FOUNDATION_FLAG` (`0x80`) as dark, low-roughness (`0.30`, `f0 = 0.065`) structural foundation substrate with subtle recessed panel lines, smoothly blended across vertex boundaries.
  - Exposes `fs` (lit HDR colour using `ambientAt` + `shadowAt` neutral hooks and rational Blinn-Phong specular, zero `fwidth` cost), `fsDebug` (separate pipeline adding uniform-control-flow `fwidth` voxel / 16 m chunk-seam grid overlay), and `fsPrepass` (sharing `vs` for bit-identical reversed-Z `'equal'` depth, octahedral normal + roughness + opaque terrain flag `1 / 255`, and unjittered static motion matching `terrain/pass.ts`).
- **`packages/render/src/digging/pass.ts`**: auto-discovered `FrameHookPass` gated behind `export const flag = 'digging'` at `DIGGING_PASS_ORDER = PASS_ORDER.terrain + 5` (`205`).
  - Reads terrain material linear albedo/roughness directly from `@arcward/content` `materials`.
  - Queues pre-meshed or raw padded density chunks (`enqueueChunk`, `enqueueDensityChunk`, `removeChunk`, `clearChunks`), draining nearest-to-camera first via partial selection bounded by `maxUploadsPerFrame` (default `4`) and `uploadSliceMs` (default `0.5 ms`), logging `digging.remesh.ms` (`obs.hist`) and `digging.uploads` (`obs.count`).
  - Participates in `PrepassPass` (`prepassKind = 'opaque'`) and automatically switches the lit colour draw to read-only `depthCompare: 'equal'` when `ctx.prepassRan` is `true`.
  - Single 32-byte-per-chunk `ChunkInstance` storage buffer (`MAX_CHUNKS = 256` default) uploaded once per non-empty frame; zero GPU work when no edited chunks are resident; idempotent `destroy()` frees every GPU resource.
- **`packages/render/src/digging/pass.browser.test.ts`**: 4 WebGPU browser integration tests covering flag-gated auto-discovery, zero-error WGSL compilation (`vs`/`fs`/`fsPrepass`), carved crater + horizontal overhang tunnel draw, HiFi `PrepassPass` depth-`equal` agreement (`0` pixels differing `> 1` LSB), foundation darkening vs rock, bounded per-frame upload draining (`4 + 2`) and removal, great-ring (`9.6e11 m`) `s = 0` wrap seam and half-ring precision parity, and 64-chunk warm frame CPU budget.
- **`packages/render/workbench/digging.html` & `packages/render/src/digging/workbench.ts`**: standalone interactive workbench (`PAD = 2` so both native and `subsample: 2` far-LOD modes satisfy `pad >= subsample`) with flat/slope/cliff/tunnel/`64`-chunk stress scenes, spherical carve/fill/flatten brush stamps, foundation flag toggle, seam-grid inspection overlay toggle (separate `fsDebug` pipeline so normal `fs` incurs zero `fwidth` derivative cost), `LOD 1 (2×)` subsample toggle, orbit/zoom controls, `window.__digBench` automation hook, and live chunk/pool/remesh/GPU stats readout.
- **`tools/bench/gpu-checks/m2-digging-mesh.ts`**: real-GPU benchmark and screenshot capture script (following `render-post.ts`).
- **`docs/log/gpu/2026-12-08-m2-digging-mesh.md` & `docs/log/gpu/2026-12-08-m2-digging-mesh/*.png`**: committed Metal 3 report and 4 visually inspected `1280×720` PNGs (`01-crater-rim-foundation.png`, `02-overhang-tunnel.png`, `03-seam-grid-great-ring.png`, `04-stress64-lod1.png`).
- **`apps/web/src/flags/digging.ts`**: registers `?flags=digging` (zero runtime impact when off).

## Shader & draw optimization log

- Baseline Metal 3 `64`-chunk stress (`3a6c68f`, unculled 6-call triplanar value noise + inline `fwidth` + unsorted draws): `1920×1080` `1.149 ms` p50 / `1.935 ms` p95; `2560×1440` `1.690 ms` p50 / `1.725 ms` p95.
- Optimized (`6e0889e`, split `fsDebug` pipeline removing `fwidth` from production `fs`, dropped unused flat `debugGrid` varying, replaced 6-call value noise with analytic rotated triplanar grain + strata and `pow` with rational Blinn-Phong specular, added zero-alloc front-to-back insertion sort in `#prepareFrame`):
  - `laptop (1920×1080, low, 64 chunks, n=30)`: `gpu.digging` **`0.713 ms` p50** (budget `0.80 ms`), `1.534 ms` p95; `render.encode` `0.068 ms` p50.
  - `hero (2560×1440, high, 64 chunks, n=30)`: `gpu.digging` **`1.070 ms` p50** (budget `1.20 ms`), `1.340 ms` p95; `render.encode` `0.064 ms` p50.
  - Pool usage (`64` chunks): `692.6 KiB` vertex, `777.0 KiB` index; `remesh p50 = 0.130 ms` (`n = 141`).
  - `0` WebGPU uncaptured errors, `0` console errors, `0` page errors.
  - Note: p95 still spikes above `0.80 / 1.20 ms` under `n = 30` idle-clock headless rAF (where Metal scales GPU clocks down between sparse ~15 fps callbacks), so **`needs-gpu-check`** is retained candidly for an active-clock non-overlapped p95 run.

## Local verification

- `pnpm exec biome check packages/render/src/digging/ apps/web/src/flags/digging.ts tools/bench/gpu-checks/m2-digging-mesh.ts` — 0 errors, 0 warnings.
- `pnpm --filter @arcward/render typecheck`, `pnpm --filter @arcward/web typecheck`, `pnpm --filter @arcward/tool-bench typecheck` — pass.
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- Post-merge `origin/main` (`d237585`, incl. `PR #507` `849be52` & `PR #527`): `biome check` (6 files, 0 err/warn), `typecheck` (`@arcward/render`, `@arcward/web`, `@arcward/tool-bench`), `node tools/check/src/cli.ts`, and Node digging vitest (`atlas-pool.test.ts` 3/3 + `surface-nets.test.ts` 12/12 = **15/15 PASS in `232 ms`**, `32³` noisy chunk `median 0.975 ms`, `max 1.045 ms`).
- Headless Apple Metal 3 Chromium (`pnpm --filter @arcward/render exec vitest run src/digging/pass.browser.test.ts`) — **1/1 file, 4/4 tests PASS (`324 ms`)**:
  - `[m2-digging-mesh] 64-chunk warm frame CPU median 0.040 ms (max 0.115 ms)` vs `0.5 ms` CPU encode budget.

## Visual inspection (`docs/log/gpu/2026-12-08-m2-digging-mesh/*.png`)

- `01-crater-rim-foundation.png`: upright stepped quarry crater with lush grass rim, carved earthen/rock walls, and sleek dark machined slate foundation panel floor (zero specular blowout after rebalancing sun radiance and `f0 = 0.065`).
- `02-overhang-tunnel.png`: arched horizontal overhang tunnel interior curving cleanly overhead with dark smooth foundation panels underfoot and no inverted triangles.
- `03-seam-grid-great-ring.png`: `9.6e11 m` great ring across the `s = 0` wrap seam with the gold `16 m` chunk-seam overlay cutting cleanly across the crater rim, wall, and foundation with zero gaps or shading seam.
- `04-stress64-lod1.png`: `8 × 8` (`64` carved chunks) tiled seamlessly at half-resolution far LOD (`subsample = 2`, `PAD = 2`) with zero inter-chunk cracks.

## Remaining follow-ups (`needs-gpu-check`)

- Non-overlapped active-clock p95 GPU check at `1920×1080` (`<= 0.80 ms` p95) and `2560×1440` (`<= 1.20 ms` p95).
- Live worker streaming connection once `m2-digging-volume` (`#515` / `PR #509`), `sim-digging` (`#529`), and the cross-LOD `TerrainPass` cutout mask seam land.
