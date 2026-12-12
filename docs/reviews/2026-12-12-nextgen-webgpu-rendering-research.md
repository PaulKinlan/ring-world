# Next-Gen WebGPU Rendering Research for Arcward (`Refs #5374, Refs #5376`)

- **Date:** 2026-12-12
- **Author:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Workstream:** Deep Sweep Workstream 8 — Research next-generation WebGPU rendering techniques for Arcward's visual quality and Apple Metal 3 Retina / mobile `60 fps` budget.
- **Tracks:** `#5374` (Deep Sweep), `#5376` (Perf Dashboard & Optimization Roadmap), `#4722` (MacBook Retina GPU budgets), `#4798` (WebGPU capability-gated speedups), `#4853` (M3 Living Ring exit gate).

---

## 1. Executive Summary & Measured Arcward GPU Baseline

Arcward already ships a remarkably modern WebGPU forward+compute renderer (`packages/render/src/`): it negotiates `'shader-f16'`, `'subgroups'`, `'texture-formats-tier1'`, `'texture-formats-tier2'`, `'texture-compression-astc'`, and `'uniform-buffer-standard-layout'` in `packages/render/src/device/{device.ts,capabilities.ts}`; runs a shared reversed-Z geometry prepass (`PrepassPass`, `PASS_ORDER.prepass = 150`); coalesces adjacent TBDR opaque passes (`ColorPassCoalescer` in `packages/render/src/frame/coalesce.ts`); already performs GPU compute culling + indirect draws in `trees`, `groundcover`, and `clouds`; and resolves dynamic-resolution jittered frames into Retina outputs via `ResolvePass` (`PASS_ORDER.resolve = 800`) and subgroup-accelerated `PostPass`.

Even after aggressive `#4722` and `#4798` optimizations, measured unquantized Apple Metal 3 (`2880x1800 -> 2429x1518 high`, `16.67 ms` `60 Hz` budget, `~5.5–8.0 ms` target headroom with scenery and dynres) exposes a clear bottleneck distribution:

| Scene (`2880x1800 -> 2429x1518 high`, `apple · metal-3`) | `gpu.frame` (med ms) | `gpu.terrain` (ms) | `gpu.prepass` (ms) | `gpu.water` (ms) | `gpu.resolve` (ms) | `gpu.post` (ms) | `gpu.clouds` (ms) | `render.encode` CPU (ms) | Source Log |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `macbook-into-the-ground-high` (Scoreboard v6 baseline) | `7.949` | `4.011` (`50.5%`) | `1.345` (`16.9%`) | `0.843` (`10.6%`) | `0.724` (`9.1%`) | `0.337` | `0.086` | `1.539–1.725` | `docs/log/2026-12-11-perf-4722-metal3-scoreboard-v6.md` |
| `macbook-into-the-ground-high` (post `#4722` frag diet) | `6.267` | `2.935` | `0.911`* | — | `0.720` (`resolve-diet`) | — | — | — | `2026-12-11-perf-4722-terrain-frag-diet.md`, `*-prepass-lean2.md`, `*-4798-resolve-diet.md` |
| `macbook-coastal-high` (post `#4722` frag diet / `resolve-diet`) | `6.083` (`5.921`) | `2.609` | `0.846`* | `0.668` (`v6`) | `0.735` (`resolve-diet`) | `0.324` (seeded `v6`/`#4803`) | `0.246` (`#5293`) | `1.539–1.725` (`v6`) | Same + `2026-12-12-perf-5293-clouds-retina-metal3.md` |
| `macbook-great-bare-high` (post `#4722` frag diet / `resolve-diet`) | `4.965` (`4.714`) | `1.478` | `0.788`* | `0.818` (`v6`) | `0.734` (`resolve-diet`) | `0.361` (seeded `#4803`) | `0.362` (`#5293`) | — | Same |

*\*`gpu.prepass` values marked with `*` are from `2026-12-11-perf-4722-terrain-prepass-lean2.md`; `gpu.resolve` / `gpu.post` / `gpu.clouds` values are from their latest dedicated Metal 3 `ABBAABBA`/`BAAB` logs (`#4798`, `#4803`, `#5293`).*

**Three structural observations drive this research:**

1. **Terrain shading + geometry (`gpu.terrain` + `gpu.prepass`) is still ~46%–61% of the Retina GPU frame** (`3.85 ms` combined in `into-the-ground`, `3.45 ms` in `coastal`), dominated by `evaluateTerrainSurfaceGrad` material blending, multi-layer texture fetches, and overdraw behind foreground terrain, trees, and groundcover.
2. **Compute-indirect architecture is uneven across passes:** `trees` (`cull.wgsl` + `shadow-cull.wgsl`), `groundcover` (`scatter.wgsl`), and `clouds` (`CLOUD_MARCH_WGSL` / tile reprojection) already use GPU compute compaction + `drawIndirect`/`drawIndexedIndirect`, whereas `terrain` (`TerrainPass` CPU bucket sorting + `pass.drawIndexed`), `fauna` (`FaunaHorizontalFrustum` CPU partitioning), and most scenery overlay passes still encode on CPU (`render.encode` `1.54–1.73 ms`, `+0.28–0.41 ms` across `52` scenery passes in Scoreboard v6).
3. **Several partial next-gen primitives already exist waiting to be generalized:**
   - `packages/render/src/reflections/hiz.wgsl` computes a **single** quarter-res reversed-Z conservative `max` mip (`hizMip1`) for SSR only — not a full mip pyramid for occlusion culling.
   - `packages/render/src/atmosphere-hifi/froxel.wgsl` computes an Order-20 `32x16x16` / `32x16x32` `rgba16float` aerial-perspective froxel volume with analytical `hifiHeroShaftShadow`, but does not yet integrate cloud shadows or local fog/mist passes (`docs/design/34-rendering-pipeline.md`).
   - `packages/render/src/resolve/resolve.wgsl` performs TAAU upscaling and dynamic resolution (`dynres.ts`), without a dedicated reactive mask for thin vegetation, water glints, particles, or emissive billboards.

---

## 2. Evaluation of 7 Modern WebGPU Rendering Techniques

### Technique 1: Visibility Buffer / Deferred Material Pass (Terrain + Foliage / Impostors)

#### Current Arcward Baseline & Cost
- **Prepass + Forward Color Separation:** `PrepassPass` (`packages/render/src/prepass/pass.ts`, `PASS_ORDER.prepass = 150`) rasterizes opaque depth (`depth32float`), `normalRoughness`, and `motion` (`rg16float`, `MOTION_CLEAR_VALUE = 2`). Afterward, `TerrainPass` (`PASS_ORDER.terrain = 200`), `TreePass` (`PASS_ORDER.trees = 220`), and `GroundCoverPass` (`PASS_ORDER.groundcover = 240`) re-transform and shade into `rgba16float` scene color.
- **Measured Metal 3 Cost:**
  - In Scoreboard v6 (`macbook-into-the-ground-high`), `surfaces` in `gpu.terrain` (`2.471 ms`) + `surfaces` in `gpu.prepass` (`0.343 ms`) cost **`2.814 ms` (`35.4%`)** of the frame before `#4722` prepass removal (`terrain-prepass-lean2.md`).
  - Even after `#4722` macro-only prepass, `TER_MAX_2_LAYERS: 1`, `TER_HAS_WATER` specialization, and `terrainParentMatUv`, **`gpu.terrain` remains `2.609–2.935 ms`** on `coastal` / `into-the-ground`, while `gpu.prepass` costs `0.788–0.911 ms`.
  - Crucially, `TerrainPass` still executes `evaluateTerrainSurfaceGrad` in fragment shaders across every visible/partially-occluded terrain quad inside `gpu.terrain`, while `TreePass` Band 0/1 alpha-cutout and dither cross-fade buckets (`buckets 128..255` in `trees/cull.wgsl`) incur `discard` HSR disruption on Apple TBDR when not separated into opaque vs fade draws.

#### Proposed Modern WebGPU Design
- **Compact 32-bit or 64-bit Software/Attachment Visibility Target (`r32uint` or `rg32uint`):**
  - Instead of shading full PBR + triplanar + shadow cascade + GTAO + terrain surface blending directly in `TerrainPass` and `TreePass` opaque geometry draws, render opaque geometry once into a visibility buffer:
    - **Target:** `r32uint` (`4 B/px`, single-channel atomic-free raster attachment, or `rg32uint` `8 B/px` when extra barycentric/instance payload avoids edge reconstruction) packing `(materialClassOrPassId << 26) | (tileSlotOrBatchId << 14) | (primitiveOrTriId)`. For curved terrain quads (`TILE_QUADS = 64`, `2` tris/quad -> `8,192` tris/tile = `13` bits!), `(isTerrain=1, tileSlot[0..511] = 9b, triId[0..8191] = 13b, morphFlag = 1b)` fits comfortably inside a single **`r32uint` `32-bit` render target** (`4 B/px`) — using screen-space UV + camera-relative ray-quad or `tileId` + `triId` lookup to evaluate exact barycentrics/morph analytically without any `normalRoughness` G-buffer store!
    - **TBDR Synergy (Apple Metal 3):** Eliminates double vertex transform (`prepass` + `color`) for opaque terrain and opaque `TreePass` Band 0/1 meshes (replacing both `prepass.opaque` + opaque `TerrainPass`/`TreePass` geometry with a single depth + `r32uint` vis-write + optional `rg16float` motion write), then runs a **single full-screen compute (or tile-classified) material resolve pass** using `deviceSupportsSubgroup32` / `subgroupOr` material bitmask binning (only shading `terrain` vs `tree` vs `water` vs `impostor` in waves that actually contain those material IDs — no divergent texture arrays across the whole screen).
- **Analytic Derivatives & Barycentrics (`ddx`/`ddy` replacement):**
  - Classic WebGPU pitfall: computing terrain micro-detail mip levels in a single compute resolve pass via finite differences or analytic Jacobian (`d(uv)/d(screenPx)`) from camera ray intersections rather than fragment `dpdx`/`dpdy`, avoiding 2x2 quad helper-lane waste on foliage silhouette triangles (a huge hidden cost in `TreePass` dense leaf triangles!).

#### Expected Visual & Performance Gain
- **Retina / Mobile Perf (Estimated Target):**
  - Removes duplicate terrain + tree vertex processing across `prepass` + color (~`0.45–0.70 ms` estimated savings) AND eliminates 2x2 helper-lane quad overshading on dense foliage/grass triangles (where `2x2` quad helper invocations often inflate fragment work `1.8x–2.5x` on fine geometry) + kills all opaque overdraw shading behind hills/trunks.
  - Combined terrain + tree opaque + prepass (`~3.85 ms` today on `into-the-ground`) has realistic headroom to drop by **`~0.9–1.5 ms` (`25%–38%`)** once terrain surface blending and opaque trees run one material evaluation per winning pixel.
- **Visual Fidelity:** Unlocks richer material authoring (e.g., bringing back 4-layer surface blending, detailed subsurface scattering on foliage, or higher-order normal filtering on Hero) because each material evaluates at most **once per visible screen pixel**, decoupled from triangle density and overdraw.

#### WebGPU / Metal 3 / Compat-Mode Caveats
- **64-bit Atomics Absent:** Core WebGPU (`WGSL`) lacks `atomicMax` on `u64` (`r64uint`) needed for Nanite-style compute software rasterization; visibility buffer **must use hardware rasterization** (`RENDER_ATTACHMENT` with `r32uint`/`rg32uint` color target + `depth32float` reversed-Z depth test).
- **Alpha-Tested / Dithered Foliage:** Hardware rasterization with `discard` still requires fragment shader alpha/dither evaluation before depth write (`TreePass` `opacity < 0.999` buckets `128..255` and `GroundCoverPass` blades); only the **material/lighting pass** defers, OR opaque wood/terrain uses zero-discard visibility while thin leaf wisps either test alpha cleanly in vis-write or stay in a compact forward alpha-tested sub-pass.
- **Metal 3 TBDR Bandwidth Check:** On Apple AGX TBDR, writing `r32uint` (`4 B/px`) + reading it in a later compute pass incurs one DRAM store + load (`~14.7 MB` @ `2429x1518`), whereas `prepass` already stores `normalRoughness` (`rgba8unorm` `4 B/px`) + `motion` (`rg16float` `4 B/px`). Replacing `normalRoughness` with `visId` keeps store bandwidth flat while deleting the entire opaque re-rasterization pass!
- **Compat Mode / Low-End Mobile:** WebGPU Compatibility Mode allows integer color attachments (`r32uint`) in render passes, **provided** `normalRoughness`-consuming passes (like SSR / GTAO) either reconstruct view-space normal from `visId` + `depth` OR run after vis-resolve writes a `normalRoughness` target (which erases half the savings if not fused).

---

### Technique 2: GPU-Driven Indirect Culling & Multi-Mip Hi-Z Depth Pyramid

#### Current Arcward Baseline & Cost
- **Partial GPU Culling Already Live:**
  - `TreePass` (`packages/render/src/trees/pass.ts`, `cull.wgsl`, `shadow-caster.ts`) runs GPU compute frustum + LOD band + rank-thinning compaction into `320` indirect buckets (`rpass.drawIndexedIndirect(..., bucket * MESH_ARG_STRIDE_BYTES)`), keeping `firstInstance = 0` for WebGPU core/compat safety.
  - `GroundCoverPass` (`packages/render/src/groundcover/scatter.wgsl`) runs compute cell evaluation + `DrawIndexedIndirectArgs` atomic compaction.
  - `CloudsPass` (`packages/render/src/clouds/pass.ts`) emits compact indirect draws.
- **Where Arcward Still Pays CPU & Overdraw Tax:**
  1. **No Occlusion Culling Anywhere:** `packages/render/src/reflections/hiz.wgsl` builds only **1 level** (`csHiZQuarter` quarter-res `1/4 x 1/4` `r32float` conservative reversed-Z `max`) strictly for SSR ray marching (`hizMip1` in `ssr.wgsl`). Neither `TerrainPass`, `TreePass`, `GroundCoverPass`, nor `FaunaPass` tests against occluded ridges/hills! In `macbook-into-the-ground-high` (canyon / occluded vista) and `great-forest-walk`, hills and cliffs hide huge numbers of distant tiles, trees, and groundcover clumps that still get culled-in and vertex-shaded.
  2. **`TerrainPass` Is Still CPU-Culled & CPU-Bucketed (`pass.ts:2620-2715`):** CDLOD tile selection, bucket sorting (`BUCKET_COUNT`), and `pass.drawIndexed(...)` run on CPU every frame, limiting dynamic occlusion culling against mountains/caves/arches.
  3. **`render.encode` CPU Overhead:** Scoreboard v6 measured `render.encode` p50 at **`1.539–1.725 ms`** (with `52` scenery passes adding `+0.28..+0.41 ms` CPU). `FaunaPass` still runs CPU `FaunaHorizontalFrustum` (`docs/log/2026-12-11-perf-5270-fauna-gpu-budget.md`).

#### Proposed Modern WebGPU Design
- **Two-Phase Reprojected Multi-Mip Hi-Z Occlusion Culling (Standard `depth32float` -> Full Mip Chain `r32float`):**
  1. **Build Full Conservative `min` (in reversed-Z: `min` of `4x4`/`2x2` depths = *farthest* depth in texel footprint!) Hi-Z Pyramid:**
     - **Critical reversed-Z math distinction:** `hiz.wgsl` currently takes `max` across `4x4` because SSR ray-marching asks "what is the nearest occluder in this block?" (conservative *front* surface). For **occlusion culling**, a bounding box/sphere at nearest corner `z_box_max` (closest to camera in reversed-Z where `near = 1.0, far = 0.0`) is safely occluded **only if** `z_box_max < min_footprint(z_hiz)` (strictly behind the *farthest* occluder pixel covering the footprint)! Arcward must add a reversed-Z `min` Hi-Z pyramid (or pack `min, max` into `rg32float` / `rg16unorm` / two channels on `texture-formats-tier1` if needed — note `r32float` needs two channels `rg32float` or `rg16float`? Care: `rg16float` loses reversed-Z precision near `0` far distance unless `r32float` or `log2`/`unorm`; keeping separate `min` mip chain in `r32float` at 1/2 res down to `1x1` takes only `~1.33 * (W/2 * H/2) * 4 B` ~ `4.9 MB` @ `2429x1518`!).
     - Even faster with **`subgroups` + single-pass downsample (SPD-style)**: downsample `full -> 1/2 -> 1/4 -> 1/8 -> 1/16 -> 1/32` in **1–2 compute dispatches** using workgroup shared memory + `subgroupMin`, instead of 6 sequential `computePass` barriers.
  2. **Phase-1 (Previous-Frame Reprojected Occluders) + Phase-2 (Post-Main-Occluder Refinement):**
     - **Phase 1 (Zero extra pass cost):** At frame start (`PASS_ORDER` right before terrain/trees), test candidate terrain tiles / tree instances / fauna / scenery AABBs projected with `prevViewProj` against the **previous frame's** Hi-Z `min` pyramid (`1` `textureSampleLevel` after picking `mip = ceil(log2(max(extentPx)))`) — or more robustly for fast camera rotation, render **only known-visible coarse terrain/occluders** (e.g., nearest 16–32 terrain tiles or prior-frame surviving occluders), build current-frame Hi-Z `min` pyramid once right after `TerrainPass` opaque prepass (`PrepassPass` `order 150`), and feed that exact current-frame Hi-Z pyramid into `TreePass` (`cull.wgsl` + `shadow-cull.wgsl`), `GroundCoverPass` (`scatter.wgsl`), and `FaunaPass`!
     - Because `TerrainPass` already draws its coarse prepass inside `PrepassPass` (`order 150`), building the current-frame terrain-only Hi-Z `min` pyramid immediately after `TerrainPass.prepass` means **`TreePass`, `GroundCoverPass`, and `FaunaPass` get exact, zero-disocclusion, current-frame terrain occlusion culling with ZERO two-phase re-draw complexity!**
  3. **Compute-Culled `TerrainPass` (`drawIndexedIndirect`):**
     - Move tile frustum + `BUCKET_*` + Hi-Z occlusion classification into a tiny compute dispatch (e.g., `<= 512` tiles = 8 workgroups of 64 threads!) emitting `DrawIndexedIndirectArgs` per bucket, eliminating CPU-side per-tile visibility loops and allowing exact Hi-Z culling of occluded valley/behind-ridge terrain tiles.

#### Expected Visual & Performance Gain
- **Performance (Estimated Target):**
  - **Occluded Views (`into-the-ground`, ridges, valley walks):** Culling hidden trees (`20%–50%` of forest tiles behind hills), hidden groundcover clumps (`scatter.wgsl` early tile/cell skip), and hidden terrain tiles cuts vertex/fragment work and `prepass` overdraw directly (**`~0.2–0.5 ms` GPU** + **`~0.1–0.3 ms` CPU** on heavy vistas).
  - **Sub-15-line win inside `TreePass` & `GroundCoverPass`:** Since both already compute-cull (`cull.wgsl`, `scatter.wgsl`), adding a 6-line `isOccludedByHiZ(center, radius)` check after frustum culling requires zero render-pass restructuring.
- **Visual Fidelity:** **Zero visual regression** when using conservative current-frame terrain Hi-Z `min` depth (a box is culled only if its nearest point + bounding slack is strictly behind the farthest terrain pixel in its projected quad); frees budget to increase tree/groundcover draw range on foreground slopes without blowing `gpu.frame`.

#### WebGPU / Metal 3 / Compat-Mode Caveats
- **No `multi_draw_indirect` in Core WebGPU:** WebGPU core has `drawIndirect` / `drawIndexedIndirect`, **not** `multiDrawIndirect` (`chromium-experimental-multi-draw-indirect` is experimental/unsafe to rely on). Workaround: Arcward's pattern in `trees/cull.wgsl` (fixed bucket count e.g. `<= 8–16` terrain material/mesh buckets or `executeBundles` / static `drawIndexedIndirect` array with `instanceCount = 0` for empty buckets) stays 100% WebGPU-core compliant.
- **`firstInstance = 0` Rule:** `trees/cull.wgsl:4` already documents this: WebGPU Compatibility Mode / GLES-backed adapters forbid non-zero `firstInstance` in indirect draws, requiring separate per-bucket offset buffers or auxiliary indirection (`aux` buffer indexed by `vertex_index` / `instance_index`).
- **`texture_depth_2d` Mip Sampling in Compat Mode:** Sampling non-zero mip levels of a `r32float` texture works cleanly everywhere (`unfilterable-float` `textureLoad` at integer mip coords `textureLoad(hizMinTex, clampCoord, mip)` avoids float-filtering feature requirements on `r32float`!).

---

### Technique 3: Compute-Driven Foliage / Groundcover / Scenery Instancing

#### Current Arcward Baseline & Cost
- **Already Compute-Driven:**
  - `GroundCoverPass` (`packages/render/src/groundcover/{pass.ts,scatter.wgsl,groundcover.wgsl}`) evaluates `0.5 m` world-anchored cells in compute (`scatter.wgsl`), compacts clumps + rocks via `atomicAdd` into `DrawIndexedIndirectArgs`, and draws curved blade clumps (`gpu.groundcover` measured near `0.000 ms` when culled/sparse in `into-the-ground`, larger up close).
  - `TreePass` (`packages/render/src/trees/{pass.ts,cull.wgsl,shadow-caster.ts}`) computes frustum, 3-tier LOD (`Band 0 full`, `Band 1 simple`, `Band 2 8x2 impostor`), and rank-thinning compaction in GPU compute (`trees-cull.f16` + `trees-shadow-cull.f16`), cutting `great-forest-walk` `gpu.shadows` by `-45.2%` p50 and `gpu.prepass` by `-20.5%` p50 (`2026-12-10-perf-736-trees-cull-metal3-f16.md`).
- **Remaining CPU Bottlenecks & Visual Ceiling:**
  1. **`render.encode` Scenery & Fauna Tax:** Scoreboard v6 showed **`52` active scenery/ambient passes** (`wind-ribbons`, `blossom-drift`, `meadow-fireflies`, `canyon-swifts`, `coastal-surf`, `thermal-eagles`, `echo-stones`, `landing-beacons`, etc.) adding **`+0.28..+0.41 ms` CPU encode** per frame and `+4..8` boot frames. `FaunaPass` (`docs/log/2026-12-11-perf-5270-fauna-gpu-budget.md`) still packs instance buffers on CPU (`packFaunaBatchInto` + `FaunaHorizontalFrustum`) and emits `11–14` CPU draw calls (`gpu.fauna` `0.136 ms` @ 1080p, `0.212 ms` @ 1440p).
  2. **Impostor & Billboards Visual Seam:** `TreePass` transitions from `Band 1` 3D mesh to `Band 2` `8x2` planar impostor billboards with 20% dithered cross-fade (`cull.wgsl`). On steep upward/downward O'Neill ring views or when the star/arch moves significantly relative to static baked atlas views, flat billboards flatten parallax vs 3D geometry.
  3. **Groundcover Range & Density Ceiling:** `scatter.wgsl` emits individual geometry blades up to `fadeStartM..maxRangeM`, beyond which terrain jumps cleanly to smooth procedural/texture shading (`farForestCanopyCore`), creating a mid-range micro-shadow/tuft discontinuity unless bridged by compute-instanced mid-range tufts or merged indirect scenery batches.

#### Proposed Modern WebGPU Design
1. **Shared Compute Scenery / Flora Instancer ("One Compaction Ring, Many Archetypes"):**
   - Unify scattered small scenery/life passes (`fauna`, `thermal-eagles`, `canyon-swifts`, `blossom-drift`, `meadow-fireflies`, `signal-cairns`, `echo-stones`) onto a single **compute-cull + `drawIndexedIndirect` megabuffer** pattern (mirroring `trees/cull.wgsl`), replacing `20+` separate JS `encode()` buffer-uploads and pass switches with `1` compute cull dispatch + indirect draws coalesced inside `ColorPassCoalescer`.
   - For `GroundCoverPass`, add **screen-space pixel-size / distance adaptive blade-count LOD** (`clumpSliceForQuality` generalized to GPU indirect multi-LOD slots: 5-blade close, 2-blade mid, 1-card distant tuft) packed inside `scatter.wgsl` using two `DrawIndexedIndirectArgs` records (`nearClumps` vs `midTufts`), extending perceived meadow depth 2x further at lower vertex cost!
2. **Octahedral Parallax-Corrected Tree Impostors (2.5D Depth-Offset Billboards):**
   - Upgrade `TreePass`'s `8x2` azimuth/elevation impostor atlas (`impostors.ts`) to store octahedral normal + linear depth (`rgba8unorm` + `r8unorm` / alpha) and blend adjacent 3 octahedral views in fragment (`impostor-draw.wgsl`) with a cheap 1-step ray-height depth offset (`@builtin(frag_depth)` omitted in opaque or enabled only on cross-fade), giving mid-distant forests dramatic stereo/lighting parallax along the curved O'Neill cylinder at near-impostor GPU cost.

#### Expected Visual & Performance Gain
- **Performance:** Collapsing remaining CPU-packed scenery/fauna encodes onto GPU indirect compaction targets **`-0.15 to -0.35 ms` CPU `render.encode`** and eliminates JS GC/typed-array churn during fast craft flight (`>= 100 m/s`), while GPU 2-LOD groundcover compaction allows `~30–40%` fewer blade vertices in the `30–90 m` band for the same visual density.
- **Visual Fidelity:** Seamless foliage density transition across the ring floor, richer distant forest silhouettes with octahedral view-blending, and unified GPU culling for large M3 flocks/fauna herds without stalling the render worker thread.

#### WebGPU / Metal 3 / Compat-Mode Caveats
- **Frag Depth Disables Early-Z on Metal 3:** Writing `@builtin(frag_depth)` in `impostor-draw.wgsl` disables Early-Z / HSR on Apple AGX GPUs. Keep `@builtin(frag_depth)` **off** on Band 2 distant impostors (or clamp strictly to conservative `less` if ever needed); rely on octahedral normal + multi-view alpha blending without depth-write overrides.
- **Instancing Storage Buffer Alignment & Vertex Pulling:** Mobile/Compat WebGPU guarantees `maxStorageBuffersPerShaderStage >= 8` (and in Compatibility mode **vertex shaders might have `0` storage buffers (`maxStorageBuffersInVertexStage == 0`)**!). Notice Arcward's `groundcover.wgsl` / `trees`: for maximum WebGPU Compatibility Mode / low-end Android safety, read compacted per-instance attributes via **vertex buffer step-mode `'instance'`** (`vertexBufferLayout`) written by the compute shader, rather than `@group(...) var<storage, read>` in the vertex stage!

---

### Technique 4: Hardware Subgroups (`subgroupAdd` / `subgroupShuffleXor` / Ballot Compaction)

#### Current Arcward Baseline & Real Metal 3 Lessons Learned
Arcward is already ahead of most WebGPU engines here, with **live Apple Metal 3 evidence on both wins and pitfalls**:
- **Verified Wins (`docs/log/2026-12-11-perf-4798-webgpu-subgroups-pass2.md` & `2026-12-10-perf-4722-resolve-subgroups-bloom-seed.md`):**
  - **`deviceSupportsSubgroup32`** (`device/subgroups.ts`, `apple · metal-3` has fixed `subgroupMinSize = 32, subgroupMaxSize = 32`):
  - **SSR `csClassifyTiles`** (`reflections/ssr.wgsl`, `(64,1,1)` 2-tile/WG): **`-38.2%` p50** (`46.42 -> 28.67 us`).
  - **Resolve -> Quarter-Res Bloom Seed** (`resolve/resolve-seed.wgsl` `csResolveSeed` + `post/bloom.ts` `prepareFromQuarterSeed`): `subgroupShuffleXor(..., 1u / 8u / 2u / 16u)` inside `16x4` (`64` threads) zero-barrier tile cut `gpu.post.p50` by **`-32%` to `-40.5%`** (`-0.172 to -0.221 ms`) and net `gpuSumP50Ms` by **`-4.5%` to `-4.7%`** (`-0.317 to -0.342 ms`), freeing `41.5 MB` readback bandwidth!
  - **Post Exposure `csReduce`** (`post/exposure.ts`, `subgroupExclusiveAdd` + `subgroupAdd`): **`-12.7%`** (`2.05 -> 1.79 us`).
  - **GroundCover `scatter cs`** (`groundcover/pass.ts`, `subgroupAdd` prefix compaction): **`-10.0%` p50** (`10.24 -> 9.22 us`).
  - **Clouds `reproj`** (`clouds/pass.ts`, `subgroupOr`): **`-7.8%` mean** (`36.10 -> 33.28 us`).
  - **Bloom `csDownFused`** (`post/bloom.ts`, `subgroupShuffleXor`): **`-5.2%` p50 / `-18.7%` mean** (`19.97 -> 18.94 us`).
- **Verified Apple Metal 3 Anti-Patterns (Crucial Empirical Guardrails):**
  1. **Texture-Cache Broadcast Beats `subgroupShuffle` for Tiny 3x3 Stencils (`resolve-diet.md`):** Trying to replace 3x3 neighbor texture fetches in `csResolveSeed` with `subgroupShuffle` across an 8x4 tile **regressed performance by `+65.8%` to `+96.3%`** on Apple Metal 3 because AGX's L1 texture cache already broadcasts adjacent texels faster than register-pressure-inflating shuffle networks!
  2. **Halving Workgroup Size Breaks Occupancy (`resolve-subgroups-bloom-seed.md`):** Using `@workgroup_size(32, 1, 1)` (`162k` workgroups @ `2880x1800`) hit a **`+0.482 ms` p95 dispatch cliff** vs `@workgroup_size(64, 1, 1)` (`81k` workgroups) with register lifetimes kept dead across `resolveAt()`.

#### Proposed Modern WebGPU Design (High-ROI Unexploited Targets)
Do **not** force `subgroupShuffle` into neighbor-texture taps. Target **reductions, ballot compaction, and wave-uniform branching** where `var<workgroup>` + `workgroupBarrier()` or global `atomicAdd` traffic currently hurts:
1. **`TreePass` `cull.wgsl` & `shadow-cull.wgsl` Wave-Aggregated Bucket Compaction:**
   - Currently `cull.wgsl` emits `atomicAdd` per surviving tree instance across up to `4,096` trees/tile (`320` buckets). When `deviceHasSubgroups(device)` is true, use `subgroupBallot(visible && bucket == b)` / `subgroupAdd` + `subgroupExclusiveAdd` (for coherent same-bucket tree tiles/subgroups, or `subgroupBroadcastFirst` fast-path when all 32 lanes hit the same LOD bucket!) to issue **one global `atomicAdd` per subgroup** instead of 32 serialized atomic ops!
2. **Hi-Z Pyramid Single-Pass Downsample (`hiz.wgsl` & New Occlusion Hi-Z):**
   - Replace sequential mip passes with a 1-dispatch `16x16` -> `8x8` -> `4x4` -> `2x2` compute mip generator using `subgroupMin` / `subgroupMax` (`32`-lane quad shuffle in registers before writing each mip level), eliminating multiple `computePass` barriers.
3. **Wave-Uniform Material / Light Branching (`prepass` / future deferred resolve & `ambient` GTAO):**
   - Use `subgroupAll(noWaterInWave)` / `subgroupAll(skyMask)` in compute passes (SSR, GTAO, Resolve, Fog/Atmosphere apply) so a 32-thread Metal SIMD group skips sky/flat blocks uniformly with zero divergent branch penalty.

#### Expected Visual & Performance Gain
- **Performance (Estimated Target):** **`-15% to -35%` on compute cull & reduction passes** (`~0.05–0.12 ms` in heavy `great-forest-walk` tree cull + shadow cull; enables nearly "free" Hi-Z mip generation at `< 0.04 ms`).
- **Visual Fidelity:** Indirect — preserves 100% bit/LSB parity while unlocking compute budget for Hi-Z occlusion culling and higher-slice atmosphere/ambient passes.

#### WebGPU / Metal 3 / Compat-Mode Caveats
- **Cross-Browser Gaps:** Safari/WebKit WebGPU and older Android Vulkan drivers may not expose `'subgroups'` yet, and `subgroup_size` varies by GPU (`4–128` on Intel/Apple/AMD/Qualcomm; `32` fixed on Apple Metal 3 & NVIDIA, `32/64` on AMD RDNA).
- **Mandatory Guardrails (Already Established by Arcward):**
  - Always gate size-agnostic ops (`subgroupAdd`, `subgroupOr`, `subgroupExclusiveAdd`, `subgroupBallot`) via `deviceHasSubgroups`, and fixed-32 shuffle layouts (`1u, 2u, 8u, 16u`) via `deviceSupportsSubgroup32` (`subgroups.ts`) + `f32`/`f16` non-subgroup WGSL fallbacks compiled cleanly.
  - Keep `subgroup` variables dead before large texture neighborhoods (`resolve-subgroups-bloom-seed.md`) so Apple Metal 3 SIMDG register occupancy stays high.

---

### Technique 5: Temporal Upscaling (TAAU) with Reactive Masks (Sharp Mobile & Retina `60 fps`)

#### Current Arcward Baseline & Cost
- **TAAU + DynRes Already Active (`packages/render/src/resolve/{pass.ts,resolve.wgsl,dynres.ts}`):**
  - `ResolvePass` (`PASS_ORDER.resolve = 800`) already performs jittered internal-to-output temporal upscaling (`DynResOptions` adjusts internal scale dynamically to hold `16.67 ms` / `60 fps`), using:
    - 1-instruction `textureGather(sceneDepth, depthSampler, ...)` depth dilation (`resolve-diet.md`, `-13.9%` p50 on `coastal-high`: `0.854 -> 0.735 ms`),
    - 5-tap Keys Catmull-Rom cubic `sampleHistory` (with sharpness control `params.tune.x` + `flatCutoff` bilinear fast-path),
    - Karis reversible tone-mapping (`TONE_KNEE = 8.0`) + YCoCg variance clamp box,
    - `MOTION_UNWRITTEN_MIN = 1.5` so sky/overlays without motion vectors reproject cleanly from depth (`prevViewProj * invViewProj`),
    - Zero-barrier subgroup bloom seed emission (`csResolveSeed`).
- **Measured Metal 3 Cost & Remaining Quality/Perf Gaps:**
  - `gpu.resolve` is **`0.720–0.735 ms`** p50 (`0.80–0.92 ms` p95) on Retina (`2880x1800`) and `#1` non-terrain production pass (`p50: 2.31 ms / p95: 4.42 ms` fleet-wide per `resolve-diet.md`).
  - **Sharpness vs Ghosting Dilemma at Low Internal Scales (`0.50–0.75x`, Mobile & Retina High):**
    - Currently, thin alpha/unwritten-motion features (**glinting water speculars, rain streaks, fireflies, blossom drift, craft booster trails, glowing horizon beacons, thin grass blades**) lack a **Reactive Mask** (`0..1` scalar reactivity per pixel). When `scale < 0.75`, TAA either **ghosts/smears** fast sparkles (long `historyFrames` / high trust) OR **shimmers/blurs** stationary terrain/horizon edges if global clamp boxes are tightened to fix particles.
    - Also, `PostPass` executes **after** `ResolvePass` at full output resolution (`2880x1800` Retina), whereas running an optional **RCAS (Robust Contrast-Adaptive Sharpening)** pass *only* as a fused tail inside/right after TAAU (or folded into final tone-map) recovers sub-native micro-contrast at `< 0.03 ms` instead of forcing internal scale higher.

#### Proposed Modern WebGPU Design
1. **1-Channel `r8unorm` Reactive / Translucency Mask (`tier1` `1 B/px`, zero `rgba16float` bloat):**
   - On `supportsTextureFormatsTier1(device)`, pack or allocate a lightweight `r8unorm` internal-res `reactiveMask` (or piggyback in the alpha/unused bits of an existing internal target: notice `prepass`'s `normalRoughness` `.a` currently holds `flagByte` `0..2` in `rgba8unorm`!). Better yet, for **post-prepass additive/translucent passes** (`water` sun-glint, `sky-trails`, `meadow-fireflies`, `blossom-drift`, `craft-boost-gates`, `weather-precip`, `clouds` composite), write a small `r8unorm` reactive mask (only `~1.8 MB` at `0.7x` Retina!) or blend alpha into a dedicated attachment during `ColorPassCoalescer` translucent sub-stage.
   - Inside `resolve.wgsl` (`resolveStep`): clamp `alpha = max(alpha, reactive * 0.85)` and scale `boxWidth` (`width * (1.0 - 0.65 * reactive)`) + damp `weight` accumulation when `reactive > 0.05`. Instant payoff: fireflies, sparks, surf foam, and rain streaks never leave stale ghostly trails across frames, allowing **more aggressive `0.65–0.75x` internal scaling** on Retina & mobile while keeping background cliffs/trees razor-stable!
2. **Luminance-Guided History Rejection + Edge-Aware RCAS Finish (Zero Extra Pass):**
   - Replace/augment the current linear `moving = clamp(distPx, 0, 1)` trust decay with **disocclusion/reactive-aware dual-box clamping** (min-max cross 5-tap + 3x3 variance clamp intersection — reduces flickering thin tree twigs at `0.6x–0.75x` upscaling without darkening silhouettes) + a single 5-tap **RCAS** pass **fused directly into `PostPass` final tone-map/output shader** (reading the already-in-register/L1 `resolvedHDR` buffer at zero extra bandwidth!).
3. **Half-Res / Checkerboard Optional Mobile Mode (`?q=low` / Phones):**
   - Pair `reactiveMask` TAAU (`0.55x–0.67x` internal scale, `4x` fewer terrain/water fragment shading pixels!) with `dynres.ts` budget target (`~12 ms` mobile / `~14.5 ms` laptop) so Retina MacBooks stay well under `6.0 ms` GPU time even with heavy M3 scenery enabled.

#### Expected Visual & Performance Gain
- **Performance (Estimated Target):** Enabling clean **0.65x–0.71x internal-scale TAAU** without ghosting or mushiness cuts `gpu.terrain + gpu.water + gpu.prepass` pixel count by **`50%–58%`** vs native `1.0x`, saving **`~0.8–1.6 ms`** on `2880x1800` Retina High and making `60 fps` comfortably achievable on mobile GPUs (M1/M2/M3 laptops & phones) with headroom to spare.
- **Visual Fidelity:** Eliminates particle/glint ghosting, tightens foliage/bark texture crispness via fused PostPass RCAS, and stabilizes distant ridge silhouettes across slow camera pans.

#### WebGPU / Metal 3 / Compat-Mode Caveats
- **`r8unorm` Storage vs Render Attachment:** `supportsR8UnormStorage(device)` requires `texture-formats-tier1`; however, **`r8unorm` as a regular `RENDER_ATTACHMENT` (`loadOp/storeOp`) is guaranteed in core WebGPU (`1 B/px`) on every browser!**
- **Multi-Target Blending Cost on TBDR:** Adding a second color attachment (`reactiveMask`) to `ColorPassCoalescer` breaks single-target `isCoalesceableDescriptor` assumptions (`idx !== 0` check in `coalesce.ts:16`!) and doubles tile register pressure during opaque passes if kept attached the whole time. **Design rule:** Only attach `reactiveMask` to the **post-opaque translucent/VFX pass group** (after `sceneCopy`, around `PASS_ORDER >= 300`), leaving opaque terrain/trees/groundcover single-attachment zero-overhead!
- **FP16 Precision in RCAS / Tone-Map:** Keep Karis tone-mapping and RCAS edge ratios in `f32` around `MAX_RADIANCE` (`60000.0`) on Metal 3 (`-ffast-math`), or clamp inputs to `65504.0` before `f16` arithmetic to avoid `+Inf -> NaN` sparkles (`resolve-diet.md` `sane()`).

---

### Technique 6: Sparse Virtual Texturing / Terrain Clipmap Caching

#### Current Arcward Baseline & Cost
- **Fixed Tile-Array Pool + Per-Pixel Multi-Layer Surface Blending (`packages/render/src/terrain/`):**
  - `GpuTileCache` (`terrain/cache.ts`) maintains an LRU `2d-array` pool (`capacity = Math.min(512, maxLayers)` on `high`, `256` on `low`, `uploadBytesPerFrame = 512 KiB` / `256 KiB`) storing per-tile `r32float` heights (`65x65`), `rg16float` slopes, and `rgba8unorm-srgb` base material albedo+roughness baked by `bakeTerrainLayerWasm` (`cache-wasm.ts`).
  - At shade time, `SurfaceLibrary` (`terrain/materials/library.ts`) streams a 16-surface (`SURFACE_COUNT`) `bc5-rg-unorm` KTX 2.0 (or `rgba8unorm` fallback) `1k`/`2k` detail normal + height/roughness texture array (`@group(3)`).
  - For every terrain pixel within detail range (`< 370 m`), `terrain.wgsl` + `terrain-material.wgsl` executes `sampleMatFootprint` (tile material array lookup + CDLOD parent-tile blend) and `evaluateTerrainSurfaceGrad` (sampling multiple surface detail layers, optional triplanar 3-axis projection on slopes, strata bands, wetness, canopy tint, and snow).
- **Measured Metal 3 Cost:**
  - Even after `#4722` `TER_MAX_2_LAYERS: 1`, `terrain-prepass-lean2`, and `terrain-frag-diet`, **terrain surface evaluation is the #1 GPU bottleneck (`2.609–2.935 ms`, >43% of total Retina frame)** in `coastal-high` and `into-the-ground-high`, strictly because **multi-layer surface material compositing + triplanar blending re-runs from raw source layers every single frame** at full internal pixel count!

#### Proposed Modern WebGPU Design
- **Camera-Centered Toroidal Terrain Shading Clipmap (or Coarse Virtual Page Cache):**
  - **Key Insight for Arcward:** Terrain height, macro slope, province palette, strata, cliff geology, wet-shore mask, and surface normal/albedo textures are **almost completely static in world `(s, u)` coordinates** (changing only slowly with season/snowline/water-tide or `digging` edits)! Lighting (`star` transmittance, CSM shadows, GTAO, speculars) is dynamic, **but baked surface albedo + tangent/world normal + roughness + AO/wetness is quasi-static!**
  - **Clipmap Cache (`rgba8unorm-srgb` Albedo + `rg8unorm` / `rgba8unorm` World Normal & Roughness):**
    - Maintain `4–6` nested camera-centered toroidal clipmap rings (`e.g., 1024x1024` texels per ring: Ring 0 `~64 m` = `6.25 cm/texel`, Ring 1 `~256 m` = `25 cm/texel`, Ring 2 `~1 km` = `1 m/texel`, Ring 3 `~4 km` = `4 m/texel`).
    - When the camera moves or flies, **only newly exposed toroidal L-shaped border strips (`~4–16 px` wide per frame, amortized within a strict tile budget)** dispatch a compute bake shader running the **full expensive 4-layer + triplanar + cliff geology + strata + `bc5` surface composite ONCE** into the clipmap cache!
    - Inside `TerrainPass` fragment (`terrain.wgsl`), **EVERY visible terrain pixel replaces 8–14 dependent texture reads + triplanar/strata ALU with `1–2` bilinear clipmap reads (or 2 for ring boundary blend) + direct PBR + CSM shadow + fog!**
  - **Incremental Dirty Invalidation:** Only mark specific clipmap rectangles dirty on `digging` voxel edits, `season-look` scrub changes, or new tile stream-in (`GpuTileCache` arrival).
- **Alternative / Fallback: Tile-Space Pre-Baked Detail Atlas (`512x512` per near LOD0/1 tile)** inside existing `GpuTileCache` slots: less total refactor than a toroidal clipmap, zero wrap-boundary seams, easy to invalidate per `TileKey` on digging/seasons, and only allocates for the ~16–32 closest active tiles!

#### Expected Visual & Performance Gain
- **Performance (Estimated Target):**
  - Moving `evaluateTerrainSurfaceGrad` (4-layer surface blending + triplanar + strata + geology) from **every-frame fragment execution (`~1.5–2.2 ms` on Retina High)** to **amortized toroidal clipmap / tile-atlas updates (`< 0.08 ms` steady walk, `~0.15 ms` fast flight)** collapses `gpu.terrain` on `macbook-into-the-ground-high` / `coastal-high` from **`2.61–2.94 ms` down toward `~0.9–1.3 ms`** (**`-1.3 to -1.8 ms` GPU savings** — nearly the single largest win possible in Arcward!).
- **Visual Fidelity:** Unlocks **full 4-layer material mixing (`TER_MAX_2_LAYERS: false`), richer cliff triplanar strata, micro-parallax / sharper `2k` surface detail, and softer province transitions at 60 fps**, because per-pixel lighting no longer pays the multi-layer texture synthesis cost.

#### WebGPU / Metal 3 / Compat-Mode Caveats
- **Texture Array Limit & VRAM:** `maxTextureArrayLayers` is guaranteed `>= 256` in WebGPU core (higher on desktop Metal 3, capped at `256` on some mobile GPUs; `cache.ts:1028` already handles `256`). A 4-ring `1024x1024` `rgba8unorm-srgb` + `rgba8unorm` clipmap uses only **`4 * 1024 * 1024 * (4 + 4) B = 32 MB`** (`4 * 512x512` = `8 MB` for mobile `?q=low`), fitting comfortably inside mobile & laptop VRAM!
- **Wrap Seam & Anisotropic Filtering Caution:** Toroidal clipmap wrap (`fract(uv)`) requires manual derivative passing (`textureSampleGrad` using world `(s, u)` derivatives computed *before* toroidal modulo wrap!) so hardware anisotropic/mip filtering does not glitch at the wrap seam!
- **Underground Caves (`underground-caves`) & High-Speed Flight (`craft` > `200 m/s`):** Very steep cliffs (`1:10` vertical overhang or cave mouths) stretch planar `(s, u)` clipmap texels; either keep steep-cliff blend fallbacks for `slope < 0.3` or fall back to direct `fs` evaluation when clipmap strip budget saturates during `300 m/s` warp/boost flight.

---

### Technique 7: Volumetric Aerial-Perspective Froxels (Unifying Sky, Fog, Arch Haze & Cloud In-Scattering)

#### Current Arcward Baseline & Cost
- **`AtmosphereHifiPass` (`packages/render/src/atmosphere-hifi/{pass.ts,froxel.wgsl}`):**
  - Already allocates and dispatches an **Order-20 compute froxel pass** (`32x16x16` slices on laptop, `32x16x32` on hero, `rgba16float` 3D volume: RGB in-scattering + A transmittance).
  - Currently (`froxel.wgsl:91-120`), it reconstructs frustum rays, queries `transTex` + `msTex` Hillaire (2020) LUTs, integrates Rayleigh + Mie + Ozone across the flat slab, and computes an **analytical** `hifiHeroShaftShadow` (`sBase`/`sStep` synthetic noise sine shadow when `u.tier.w > 0.5`).
  - **The Gap:** As noted in `docs/design/34-rendering-pipeline.md:105`, the design calls for froxel light shafts driven by **live shadow maps and the cloud shadow map**. Right now, `froxel.wgsl` runs at Order `20` *before* `CloudsPass` (`shadowmap.ts` cloud shadow map) and *before* CSM shadow map updates (`ShadowsPass`), while separate localized mist/haze passes (`valley-mist`, `canopy-mist`, `airglow-limb`, `endcap-veil`, `arch-sunbeams`, `sea-smoke`) draw independent additive/alpha overlays that do not occlude behind terrain ridges or match cloud shadow corridors consistently!

#### Proposed Modern WebGPU Design
- **True Unified Froxel Pipeline (`Order` moved post-Shadows & post-CloudShadowMap, e.g., `Order ~160–190` before `TerrainPass`):**
  1. **Temporal Reprojection + Blue-Noise Jittered Raymarch (`64x36x32` or `128x72x48` Hero, exponential depth slices):**
     - Store a ping-pong `3D` froxel history (`rgba16float` at `64x36x32` = `0.59 MB` per volume! Double-buffered = only **`1.18 MB` VRAM**!) with Halton/blue-noise Z-jitter per slice and exponential temporal blend (`0.90–0.95` history weight for smooth noise-free god-rays, clamped on fast camera turn or reprojected via `prevViewProj`).
  2. **Bind Live CSM Shadows + Cloud Shadow Map + Height/Valley Density Field:**
     - Inside `buildFroxel`, sample `cloudShadowTex` (`CloudsPass`) and cascade shadow maps (`ShadowResources`, `shadowAtWgsl`) at each slice center so **real moving clouds carve dramatic volumetric crepuscular rays across valleys and beneath the O'Neill arch**!
     - Fold deterministic **valley-inversion mist / humidity density** (height above terrain/water + moisture field) directly into the froxel scattering density step, replacing separate additive `valley-mist` / `arch-sunbeams` full-screen/mesh passes with physically coherent depth-aware volumetric air.
  3. **In-Shader Front-to-Back Accumulation (`csAccumulateFroxel`) + Uniform 1-Tap Apply:**
     - First pass evaluates density + lit in-scattering per voxel (`32–48` slices independently parallelized across Z, or subgroup prefix-scan), second pass (or single-dispatch thread-per-(x,y) column scan like `froxel.wgsl` today) integrates Beer-Lambert transmittance + accumulated radiance front-to-back into `froxelOut`.
     - Terrain, water, trees, and horizon skirt sample **1 trilinear 3D texture fetch** (`textureSampleLevel(froxelOut, linearClamp, vec3(uv, zSlice), 0.0)`), ensuring **every opaque & transparent surface shares identical atmospheric perspective and light shafts**.

#### Expected Visual & Performance Gain
- **Visual Fidelity (Headline Impact for Arcward):** Seeing real cloud shadows slice glowing sunbeams through valley mist and up toward the O'Neill ring arch — cleanly occluded behind mountain silhouettes and fading naturally with altitude — directly fulfills the `34-rendering-pipeline.md` vision and elevates "Quiet Wonder" screenshots immediately!
- **Performance (Estimated Target):**
  - Moving `froxel.wgsl` from `32x16x32` (`16,384` columns x 32 slices) to **temporally-accumulated `64x36x32`** (`73,728` columns) with Z-jittered **1-shadow + 1-cloud-shadow tap per slice** keeps GPU cost around **`~0.12–0.22 ms`** on Metal 3 (replacing **`~0.15–0.30 ms`** of fragmented `arch-sunbeams` / `valley-mist` / `endcap-veil` overlay draws if consolidated, net neutral or net win on frame budget while massively upgrading fidelity!).
  - On `?q=low` / phones, drop resolution to `32x18x16` without shadow-map sampling (keeping cloud shadow + analytic haze at `< 0.05 ms`).

#### WebGPU / Metal 3 / Compat-Mode Caveats
- **`rgba16float` 3D Storage Texture Requirement (`texture_storage_3d`):**
  - Core WebGPU requires **`rgba16float` (`8 B/px`)** for `write`-only `texture_storage_3d` (note: `CloudsPass` already proved `r8unorm` 3D storage works with `'texture-formats-tier1'`, whereas HDR color in-scattering needs `rgba16float` or `'rg11b10ufloat'` + separate `r8unorm` transmittance on Tier-1). Using `rgba16float` at `64x36x32` (`0.59 MB` per texture) is small enough that **core WebGPU without extensions** handles it reliably everywhere!
- **Froxel Temporal Ghosting Under Fast Craft Flight:**
  - When flying at `>= 150 m/s` or rotating fast, `3D` world-space reprojection across coarse `64x36` cells can alias at silhouette discontinuities; clamp blend factor down using camera velocity magnitude (`prevViewProj` delta) and bias `zSlice` near depth edges (`bilinear + depth weight` or slightly conservative `0.85` decay during rapid turns).
- **Pass Ordering Dependencies:** Must run **after** `ShadowsPass` and `CloudsPass` shadowmap update (`CloudsPass` can split shadowmap compute earlier or run before `Order 195`) and **before** `TerrainPass` (`Order 200`) and `AtmoHifiApplyPass`!

---

## 3. Comparative Evaluation Matrix

| # | Technique | Retina `60 fps` Gain (Est. on `into-the-ground`) | Visual Fidelity Impact | Compat / Safari / Mobile Safety | Fits Arcward Architecture & Disjoint PRs? |
| --- | --- | --- | --- | --- | --- |
| **T6** | **Terrain Clipmap / Tile Material Caching** | **Very High (`-1.3 to -1.8 ms`)** | **High** (enables 4-layer + full strata/triplanar) | High (uses standard `rgba8unorm` arrays + `textureSampleGrad`) | Medium-High (`packages/render/src/terrain/` only, behind `?flags=terrain-clipmap`) |
| **T5** | **TAAU + Reactive Mask + Fused Post RCAS** | **High (`-0.8 to -1.6 ms` via 0.65–0.75x dynres)** | **High** (kills ghosting, sharpens foliage/cliffs) | High (`r8unorm` RT is core WebGPU; RCAS uses pure shader ALU) | **Very High** (`resolve/` + translucent attach + `post/` RCAS, behind `?flags=taau-reactive`) |
| **T2** | **Multi-Mip Hi-Z Occlusion Culling (`min` Pyramid)** | **Medium-High (`-0.2 to -0.5 ms` GPU + `-0.1–0.3 ms` CPU)** | **Neutral–Positive** (frees budget for density) | High (`r32float` `textureLoad` + `drawIndexedIndirect` `firstInstance=0`) | **Very High** (`prepass`/`reflections/hiz` + `trees/cull` + `groundcover/scatter`, `?flags=hiz-cull`) |
| **T1** | **Visibility Buffer + Deferred Material Resolve** | **High (`-0.9 to -1.5 ms`)** | **Very High** (decouples triangles from PBR cost) | Medium (`r32uint` RT + analytic `dpdx`/`dpdy`; reshapes `prepass`/TBDR) | Medium-Low (cross-cuts `prepass`, `terrain`, `trees`, `ssr`, `ambient` — larger refactor) |
| **T7** | **Unified Volumetric Froxels (Shadows + Clouds + Mist)** | Neutral (`-0.05` to `+0.10 ms` net after mist consolidation) | **Transformative** (real cloud god-rays + mist) | High (`rgba16float` `texture_storage_3d` is core; `< 1.2 MB`) | High (`atmosphere-hifi/` + pass order tweak, behind `?flags=froxel-volumetrics`) |
| **T4** | **Hardware Subgroups Wave Compaction (`trees/cull`, `hiz`)** | **Low-Medium (`-0.05 to -0.12 ms`)** | Neutral (enables free Hi-Z mips) | Medium (`'subgroups'` absent on some Safari/mobile; needs fallback) | **Very High** (isolated inside `cull.wgsl` + `hiz.wgsl`, uses `deviceHasSubgroups`) |
| **T3** | **Compute Scenery/Fauna Instancing & 2.5D Impostors** | **Medium CPU (`-0.15 to -0.35 ms` `render.encode`)** | Medium-High (parallax distant forests + dense grass) | Medium (Compat vertex-stage storage limit -> use `'instance'` VB) | High (incremental per-pass migration behind flags) |

---

## 4. Ranked Top-3 Prototype Roadmap (Ready for Flagged `ABBAABBA` Gate)

To stay aligned with Arcward's multi-agent discipline (small disjoint PRs inside single package folders, `?flags=` gated, verified via balanced `ABBAABBA` Apple Metal 3 timestamps and `7/7` `1920x1080` visual parity checks), here is the recommended **Top-3 Prototype Order**:

### Prototype #1 (Highest Immediate Budget + Quality ROI): `T6` — Amortized Terrain Tile / Toroidal Material Cache (`?flags=terrain-clipmap`)
- **Why #1:** `gpu.terrain` (`2.609–2.935 ms`) is still `~43%–47%` of the entire Retina frame (`macbook-coastal-high` / `macbook-into-the-ground-high`). Every other pass combined is smaller than `terrain`. Moving `evaluateTerrainSurfaceGrad` out of per-frame fragment evaluation into a camera-centered cached surface albedo+normal clipmap (or per-near-tile baked `512x512` `rgba8unorm-srgb` + `rg8unorm` cache inside `GpuTileCache`) attacks the #1 bottleneck directly **without touching any other render pass**!
- **Scope & Ownership:** Strictly `packages/render/src/terrain/` (`cache.ts`, `terrain-material.wgsl`, `terrain.wgsl`, `pass.ts`, new `clipmap.ts`), gated behind `?flags=terrain-clipmap`.
- **Implementation Sketch:**
  1. Start with a 4-ring (`1024x1024`, `32 MB` high / `512x512`, `8 MB` low) toroidal surface clipmap (`albedoRoughness` `rgba8unorm-srgb` + `worldNormalFlags` `rgba8unorm`), updating only exposed border strips (`<= 16 px` width or `<= 8` tile blocks/frame) using the full 4-layer `evaluateTerrainSurfaceGrad` compute baker.
  2. Sample the clipmap in `terrain.wgsl` with seam-safe `textureSampleGrad` on unwrapped world `(s, u)` derivatives + apply dynamic shadows, GTAO, wetness tint, and fog.
- **Target Gate (`ABBAABBA` + `7/7` Visual):**
  - `gpu.terrain` p50 drops by **`>= 1.0 ms` (`>= 35%`)** on `macbook-into-the-ground-high` and `macbook-coastal-high` (`gpu.frame` cleanly **`< 5.0 ms`** on Retina High!).
  - `7/7` `1920x1080` Metal 3 visual parity passes `< 2.5%` (or strictly sharpens quality when testing 4-layer restoration).

### Prototype #2 (Lowest Risk, Fast Cross-Pass Win): `T2` (+ `T4`) — Current-Frame Terrain `min` Hi-Z Pyramid + Compute Occlusion Culling (`?flags=hiz-cull`)
- **Why #2:** `TreePass`, `GroundCoverPass`, and `CloudsPass` **already have GPU compute cull pipelines**, and `reflections/hiz.wgsl` already proves `textureGather` depth downsampling on Metal 3. Adding a **reversed-Z `min` Hi-Z mip chain** right after `PrepassPass` terrain draws takes minimal plumbing and immediately stops rendering occluded trees, tree shadow casters (where applicable via frustum/Hi-Z), and groundcover behind hills and canyon walls (`into-the-ground`, `great-forest-walk`).
- **Scope & Ownership:**
  - Slice 2a: Generalize `packages/render/src/reflections/hiz.wgsl` (or add `packages/render/src/prepass/hiz-min.ts` + subgroup-accelerated SPD downsample) to output a compact `r32float` `min` mip chain (`1/2 -> 1/32` resolution, `~4.9 MB` @ Retina) from `ctx.depthView` right after opaque terrain prepass.
  - Slice 2b: Bind `hizMinTex` inside `trees/cull.wgsl` and `groundcover/scatter.wgsl` (plus wave-aggregated `subgroupBallot` bucket compaction in `cull.wgsl`) behind `?flags=hiz-cull`.
- **Target Gate (`ABBAABBA` + `7/7` Visual):**
  - **`0` false-culled geometry pixels** across all `7/7` `1920x1080` reference views (`< 0.05%` diff — conservative screen-AABB + bounding-sphere radius test against `textureLoad(hizMinTex, ..., mip)`).
  - Measurable reduction in `gpu.trees` / `gpu.groundcover` / `gpu.prepass` on terrain-occluded benches (`macbook-into-the-ground-high`, `great-forest-walk`) and zero regression on open-sea `macbook-great-bare-high`.

### Prototype #3 (Sharp Mobile & Retina `60 fps` + "Quiet Wonder" Visuals): `T5` — TAAU `r8unorm` Reactive Mask + Fused PostPass RCAS (`?flags=taau-reactive`), paired with `T7` Unified Volumetric Froxels (`?flags=froxel-volumetrics`)
- **Why #3:** Combining `T5` (makes `0.65x–0.75x` dynamic resolution look indistinguishable from native `1.0x` Retina without spark/water/particle ghosting) with `T7` (wires existing `ShadowResources` + `CloudsPass` shadow map into `atmosphere-hifi/froxel.wgsl` with ping-pong temporal stabilization) delivers the highest **user-visible visual quality + mobile/laptop frame stability** jump:
  - **Sub-step 3A (`T5`, `packages/render/src/{resolve,post,frame}/`):** Allocate `r8unorm` internal-res `reactiveMask` attached only during post-opaque translucent/glint draws (`water`, `weather-precip`, `blossom-drift`, `meadow-fireflies`, `craft-boost-gates`), wire reactive blend damping into `resolve.wgsl`, and fuse 5-tap RCAS sharpening into `PostPass` final output. Gate: sharper `scale = 0.67` reference comparison (`error` & flicker improvements in `resolve/pass.browser.test.ts`, `< +0.04 ms` resolve/post overhead).
  - **Sub-step 3B (`T7`, `packages/render/src/atmosphere-hifi/`):** Move `froxel.wgsl` evaluation after `ShadowsPass` and cloud shadowmap update, bind `cloudShadowTex` + `shadowAtWgsl`, enable temporal ping-pong accumulation (`64x36x32` `rgba16float`), and feed mist/god-rays into `AtmoHifiApplyPass` behind `?flags=froxel-volumetrics`. Gate: `< 0.25 ms` total `gpu.atmoHifi` cost on Retina High + zero temporal streaking in `ABBAABBA` camera pan tests.

---

## 5. Recommended Next Execution Steps

1. **Do NOT touch core shared targets across multiple passes until Prototype #1 or #2 proves out cleanly behind `?flags=`** using `apps/web` + `tools/bench` for the planned Design 64 `ABBAABBA` paired runs (#5374 Phase 1 — not yet landed; `--headless --enable-dawn-features=disable_timestamp_query_quantization`).
2. **Track in `#5376`:** Feed `gpu.terrain`, `gpu.prepass`, `gpu.resolve`, and `render.encode` numbers from Prototype #1 (`terrain-clipmap`), Prototype #2 (`hiz-cull`), and Prototype #3 (`taau-reactive`, `froxel-volumetrics`) directly into the planned Design 64 Perf Dashboard (`tools/bench/src/auto-research/`, #5374 Phase 1 — not yet landed) so every future shader change is judged automatically on real Apple Metal 3 distributions.
