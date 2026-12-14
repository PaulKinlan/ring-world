# Fix high-altitude terrain blockiness and LOD/shading pop-in (#6278)

[antigravity] Addressed high-altitude terrain blockiness and major terrain/skirt pop-in vectors across `packages/render`:

## Changes
1. **WebGPU `maxTextureArrayLayers` negotiation (`packages/render/src/device/device.ts`):**
   - Requests `requiredLimits: { maxTextureArrayLayers: Math.min(2048, adapter.limits.maxTextureArrayLayers) }` when the adapter supports `> 256` layers (with automatic fallback if rejected), unlocking `qualityTerrainConfig('high')`'s full 512-layer cache so parent retention, velocity prefetch, and high-altitude `lodC` are no longer clamped to 256 layers.
   - Raised terrain `uploadBytesPerFrame` (`packages/render/src/terrain/cache.ts`) from `256 KiB` / `512 KiB` to `512 KiB` / `1024 KiB` (low / high), halving tile streaming pop-in duration.
2. **Altitude-relative coarse/farCoarse mesh thresholds (`packages/render/src/terrain/pass.ts`):**
   - Keyed `coarseMinLevel` and `farCoarseMinLevel` as `baseMinLevel + finestActiveLevel`. Ground views (`finestActiveLevel = 0`) keep identical draw/vertex budgets across open rings and capped cylinders, while high-altitude flight keeps crisp 65x65 geometry directly beneath the camera instead of collapsing into blocky 17x17 triangles.
3. **CDLOD parent protection & prefetch (`packages/render/src/terrain/stream.ts`):**
   - Protects and prefetches immediate parent `L+1` tiles whenever any corner of a tile enters its morph band (`sel.morph > 0 || sel.distanceM + tileEdgeM(level) * SQRT2 >= sel.morphStart`), preventing height/normal snaps across `L / L+1` transitions.
4. **`f9d95340` shader pop-in, seam & UB fixes:**
   - `packages/render/src/terrain/terrain.wgsl`: fixed `farCoarse` ancestor fallback (`!isFarCoarse || uvScale < 0.999`), aligned Low detail `macroFade` upper edge to `detailMaxD` (`110 m`), and added smooth `1600..2500 m` fade for Low land specular.
   - `packages/render/src/terrain/surface-helpers.wgsl`: fixed degenerate `smoothstep(1200.0, 1200.0, d)` UB on Low (`600..1200 m`), and added smooth fade-out ramps for Low cliff geology (`1100..1600 m`) and far forest canopy (`5500..8000 m`).
   - `packages/render/src/terrain/pass.ts`: kept `TER_HAS_GEOLOGY` enabled on `BUCKET_MID_STEEP` (eliminating geology popping off at `228..530 m` and back on at `530 m`) and kept `TER_HAS_SMOOTH_SLOPE` active on `ring`/`mid` buckets on High quality.
   - `packages/render/src/terrain-clipmap/terrain-clipmap-fs.wgsl`: updated stale `parentLayer` mask from `& 0x03ffffffu` to `& 0x007fffffu`.
5. **Continuous `refH` damping (`packages/render/src/terrain/pass.ts`):**
   - Exponentially damps `#sampleReferenceHeight` during continuous movement while snapping immediately on first frame, ring switch, or camera jumps `> 500 m`, eliminating synchronized whole-horizon LOD pops when crossing steep tile boundaries.
