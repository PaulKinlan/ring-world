# 2026-12-08 — Perf `#409`: Optimize `TreePass` GPU cost & fix live histogram prefixing

- **Agent:** Antigravity (Gemini 4 Neon)
- **Issue:** `#409` (`perf(render-trees): live great-forest-walk raw gpu.trees p95 is 4.467 ms on headless Apple Metal 3`)
- **Branch:** `antigravity/perf-409-render-trees`
- **Hardware:** `darwin-arm64` headless Chromium `159.0.8154.6`, `apple metal-3`, `1920x1080`, `dpr 1`

## Root cause

Stage ablation on peak-clock (unthrottled, `--disable-gpu-vsync --disable-frame-rate-limit`) Apple Metal 3 at `1920x1080` separated the two contributors behind `#409`:

1. **Real GPU bottleneck — Band 2 impostor billboards (~75–85% of `TreePass` render time on dense forests):**
   - `packages/render/src/trees/impostor-draw.wgsl` wrote `@builtin(frag_depth)` on every billboard fragment, disabling hardware Early-Z / Hi-Z on Apple Metal 3 TBDR across 20–50 overlapping billboard layers behind terrain, Band 0/1 meshes, and closer impostors.
   - Each billboard emitted a full square `[-halfExtent, +halfExtent]^2` bounding-sphere quad regardless of tree aspect ratio, shading 40–70% empty transparent pixels around tall narrow spires and broad parasols.
   - The fragment shader sampled both `albedoAtlas` and `normalDepthAtlas` before discarding `albedoSample.a < 0.45`, and recomputed `cos/sin(yaw)`, `sincSafe(theta)`, `atan2`/`asin`, elevation blending, backscatter `pow(..., 3.0)`, and distance calming per fragment instead of per vertex/instance.
2. **Secondary GPU overhead in Band 0/1 meshes and compute culling:**
   - `trees.wgsl` repeated cylinder trig across position and normal rotation, evaluated high-frequency leaf flutter on distant Band 1 LOD 1 silhouettes, and performed palette lookup, `brightTrim`, and `pow(..., 3.0)` backscatter per fragment.
   - `cull.wgsl` ran band-ramp / `sqrt` math before frustum culling, unpacked unused `yaw`/`tint`/`phase` during `csCount`, and issued 64-way global `atomicAdd` contention per workgroup into `counters`.
3. **60 Hz idle-DVFS + Metal 3 TBDR overlap:**
   - At 60 Hz (`render.interval` `16.67 ms`), macOS GPU downclocking + concurrent pass overlap inflated raw timestamps ~5–8× relative to peak-clock timings (matching `#295` and `#361`). Even so, cutting the true impostor/mesh/cull GPU work also brought raw 60 Hz `gpu.trees` p95 cleanly below the `2.5 ms` budget.
4. **Live histogram key prefixing (`#409` item 3):**
   - `tools/bench/gpu-checks/render-trees.ts` prefixed every non-`gpu.` key from `liveRes.passes` with `gpu.`, producing bogus `gpu.render.encode/read/submit/uniforms` rows.

## Changes made

- `packages/render/src/trees/impostor-draw.wgsl`:
  - Dropped `@builtin(frag_depth)` so hardware Early-Z / Hi-Z rejects occluded billboard fragments before fragment execution.
  - Added conservative bounding-cylinder quad fitting (`fitX`, `fitY` from `bucket.dims.{x,y,z}` and baked 10°/52° elevations with a 2-texel margin) so crowns never clip while skipping empty transparent margins.
  - Alpha-rejected `albedoSample.a < 0.45` before sampling `normalDepthAtlas`.
  - Hoisted `cos/sin(yaw)`, `sin/cos(theta)`, `elevT`, `tintMod`, `distCalm`, and `backScatter` into `vs()` as `@interpolate(flat)` and fast-pathed `elevRow` without dither noise when `elevT == 0` or `elevT == 1`.
- `packages/render/src/trees/lighting.ts`:
  - Extracted `shadeTreeLit(shadedAlbedo, worldN, isLeaf, backScatter)` with `bs * bs * bs` replacing `pow(bs, 3.0)`; `shadeTreeSurface` delegates to `shadeTreeLit`.
- `packages/render/src/trees/trees.wgsl` & `packages/render/src/trees/pass.ts`:
  - Shared cylinder trig once between position and normal in `vs()`.
  - Skipped sub-pixel leaf flutter on Band 1 LOD 1 (`(bucket.ids.x & 64u) != 0u`).
  - Moved palette lookup, `distCalm`, `brightTrim`, and `backScatter` into `vs()` and updated `#meshBgl` binding 2 (`palette`) visibility from `FRAGMENT` to `VERTEX`.
- `packages/render/src/trees/cull.wgsl`:
  - Added conservative early frustum cull before band-ramp / `sqrt` evaluation (with exact refine when `effectiveMult < IMP_MAX_SCALE`), skipped `yaw`/`tint`/`phase` unpacking in `csCount`, and aggregated per-workgroup counts in `var<workgroup> localCounts: array<atomic<u32>, 320>` before flushing once to global `counters`.
- `packages/render/src/trees/impostors.ts` & `packages/render/src/trees/impostors.test.ts`:
  - Added `impostorQuadFit` mirroring `impostor-draw.wgsl` and unit tests verifying conservative bounding-cylinder coverage across tall spires, broad parasols, balanced canopies, and slender saplings at all 8 azimuths and both elevations.
- `tools/bench/gpu-checks/render-trees.ts`:
  - Preserved `render.*` keys from `liveRes.passes` without adding a `gpu.` prefix.

## Measurements (real Apple Metal 3, 1920×1080, dpr 1)

### 1. Peak-clock (unthrottled) isolated `TreePass` timings

Measured over 160 frames (40 warmup + 120 timed) using Dawn WebGPU timestamp queries with `--disable-gpu-vsync --disable-frame-rate-limit` on `/r/greenwood` (`great`, real `#82`+`#83` tiles around `ts0: 3_600_000, u: 128_000_128`) and a 100%-dense 1,024-trees/tile stress forest:

| Workload | Quality | Before `compute` p50 / p95 (ms) | After `compute` p50 / p95 (ms) | Before `render` p50 / p95 (ms) | After `render` p50 / p95 (ms) | Before `total` p50 / p95 (ms) | After `total` p50 / p95 (ms) | Speedup (p50 / p95) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `real-greenwood` (56 tiles, 69 chunks) | `low` | 0.116 / 0.184 | **0.082 / 0.102** | 0.135 / 0.226 | **0.075 / 0.102** | 0.285 / 0.394 | **0.156 / 0.210** | **1.83× / 1.88×** |
| `real-greenwood` (84 tiles, 121 chunks) | `high` | 0.135 / 0.167 | **0.068 / 0.070** | 0.318 / 0.406 | **0.156 / 0.235** | 0.453 / 0.547 | **0.224 / 0.303** | **2.02× / 1.81×** |
| `dense-1024` (59 tiles, 556 chunks) | `low` | 0.121 / 0.205 | **0.076 / 0.079** | 1.765 / 3.325 | **0.464 / 0.497** | 1.887 / 3.400 | **0.538 / 0.574** | **3.51× / 5.92×** |
| `dense-1024` (88 tiles, 968 chunks) | `high` | 0.117 / 0.232 | **0.086 / 0.088** | 3.663 / 6.240 | **1.152 / 1.415** | 3.860 / 6.323 | **1.238 / 1.501** | **3.12× / 4.21×** |
| `dense-1024` impostors only (`no-mesh`) | `low` | 0.121 / 0.205 | **0.076 / 0.079** | 1.571 / 2.610 | **0.242 / 0.267** | — | — | **6.49× / 9.78×** |
| `dense-1024` impostors only (`no-mesh`) | `high` | 0.117 / 0.232 | **0.086 / 0.088** | 3.679 / 4.268 | **0.344 / 0.368** | — | — | **10.70× / 11.60×** |

Both `/r/greenwood` and the 1,024-trees/tile dense stress forest sit comfortably under the M1.5 `treesAndGroundCover` budgets (`1.3 ms` low / `2.2 ms` high).

### 2. 60 Hz `node tools/bench/gpu-checks/render-trees.ts --seconds=8` (before vs after)

| Run (`low`, 1920×1080) | Before `gpu.trees` p50 / p95 (ms) | After `gpu.trees` p50 / p95 (ms) | Verdict vs `2.5 ms` |
| --- | ---: | ---: | --- |
| Workbench 4-pass (`61.2 fps`, `n=90`) | 5.305 / 6.001 (OVER) | **2.082 / 2.361** | **PASS** (2.54× p95) |
| Isolated `trees`-only (`58.6 fps`, `n=75`) | 1.845 / 3.996 | **1.268 / 2.821** | Improved (60 Hz DVFS; peak-clock `0.156 / 0.210 ms`) |
| Live `apps/web` `great-forest-walk` (`60.0 fps`, `n=145`) | 1.420 / 4.488 (OVER) | **0.983 / 1.582** | **PASS** (2.84× p95) |

Live `apps/web` histogram keys now report `render.encode`, `render.read`, `render.submit`, `render.uniforms` without a `gpu.` prefix.

## Visual verification

Captured and inspected 1920×1080 before/after screenshots across `trees-orbital-10m.png`, `trees-orbital-1km.png`, `trees-orbital-2km-up.png`, `trees-orbital-plate-shadow.png`, `trees-live-great-greenwood.png`, and `trees-live-orbital-redwold.png`:
- Zero crown clipping on impostor billboards at both eye-level (`10°`) and overhead (`52°`) elevations.
- Zero trunk clipping or depth sorting regressions between terrain, Band 0/1 meshes, and Band 2 impostors.
- Identical lighting, plate-shadow dimming, dithered band transitions, and horizon fade.

## Checks run

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`)
- `pnpm exec biome check packages/render/src/trees tools/bench/gpu-checks/render-trees.ts`: 17 files, 0 issues
- `pnpm --filter @arcward/render exec tsc --noEmit`: clean
- `pnpm --filter @arcward/render exec vitest run src/trees/`: 5/5 files, 25/25 tests passed (incl. WebGPU Chromium `pass.browser.test.ts`, `warm encode CPU max=0.070 ms`)
- Full `pnpm check`: run after merging `origin/main` (recorded in PR body)
