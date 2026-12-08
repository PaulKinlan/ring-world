---
id: m2-digging-volume
title: "Sparse per-chunk editable terrain volume and foundation depth"
milestone: M2
wave: 10
package: packages/worldgen
owns:
  - packages/worldgen/src/volume/**
  - packages/worldgen/src/index.ts   # export lines only
depends_on: [core-contracts, detmath, noise, ringspec, worldgen-terrain]
critical_path: true
size: M
design:
  - 10-digging-and-building.md
  - 16-caves-and-underground.md
  - 21-player-movement-and-camera.md
  - 22-multiplayer.md
  - 05-architecture.md
  - 08-performance-and-observability.md
---

## Goal

Give the world a deterministic, editable 3D signed-distance field built lazily on top of
the existing height field so players can dig, fill, flatten and smooth holes, shafts and
overhangs anywhere between the surface and the unbreakable sculpted ring foundation, at
zero memory cost for untouched terrain (decision `2026-12-07-digging-and-building`, design
`10-digging-and-building.md`). All runtime integration remains behind `?flags=digging`
until M2 completes; `/r/...` untouched views continue to allocate zero volume chunks.

## Consumes

- From `@arcward/core`: `RingPos`, `MaterialId`, `Ground`, `CapsuleHit`, `TILE_BASE_M`
  (`64`), `TILE_QUADS` (`64`), `floorMod`, `normalisePos`, `deltaPosS`.
- From `@arcward/detmath`: `clamp`, `smoothstep` (and strictly deterministic `@arcward/detmath`
  ops — no `Math.sin`, `Math.cos`, `Math.exp`, `Math.log`, `Math.pow`, `Math.atan2`,
  `**`, `Date.now`, or `performance.now` inside `packages/worldgen/src/**`).
- From `@arcward/noise`: seeded deterministic 2D noise (`fbm2`) for sculpting bedrock
  thickness smoothly without duplicating ring-wide allocations.
- From `packages/worldgen`: `RingContext` (`tilesAround0`, `waterLevelM`,
  `foundationBandM`, `materialIds`, `invHalfWidthM`), `baseHeightAt`, `heightAt`,
  `groundAndWaterAt` (internal in `src/terrain/layers.ts`), `materialAt`, `groundFor`,
  `raycastGround`, and `RaycastHit`.
- Existing `@arcward/content` material ids via `ctx.materialIds` (`water`, `sand`,
  `grass`, `rock`, `snow`, `foundation`) — no new core or content contract is required by
  this task.

## Produces

All exports live in `packages/worldgen/src/volume/` and are re-exported from
`packages/worldgen/src/index.ts`. Design `10-digging-and-building.md` currently marks its
depth figures as **proposed**; keep them isolated as named constants in `foundation.ts` so
later tuning requires no codec or call-site redesign.

### Constants and types

- `VOLUME_CHUNK_VOXELS = 16`: interior voxels per axis (`16 × 16 × 16 = 4,096` cells per
  chunk). With `VOLUME_VOXEL_M = 1`, each horizontal column is `16 × 16 m`, tiling
  `TILE_BASE_M = 64 m` cleanly in a `4 × 4` grid with exact circumferential wrap modulo
  `ctx.tilesAround0 * 4` (zero seam remainder, uniform precision on great rings).
- `VOLUME_VOXEL_M = 1`: grid spacing in metres, matching level-0 terrain vertex spacing
  (`TILE_BASE_M / TILE_QUADS`).
- `VOLUME_PAD = 1`: 1-voxel ghost apron per side (`18 × 18 × 18 = 5,832` samples) for
  seam-free smooth meshing and central-difference gradients in downstream `m2-digging-mesh`.
- `VOLUME_BAND_M = 2`: half-width of the narrow-band clamped signed distance mapped to
  `Int8Array` in `[-127, 127]` (`+127` solid `>= +2 m` inside ground, `0` isosurface,
  `-127` air `<= -2 m` above ground; outward terrain normals point along `-grad(sdf)`;
  `2 / 127 ≈ 1.57 cm` resolution; `-128` unused so negation is exact). This matches the
  aligned positive-solid (`sdf >= 0`) polarity in `m2-digging-mesh` (`PR #495`, `99798bd`);
  any consumer that expects negative-solid samples must negate each quantised byte at its
  adapter boundary before deriving gradients or winding.
- `VOLUME_MATERIAL_INHERIT = 0xff`: sentinel byte in optional per-chunk material override
  arrays meaning "read `subsurfaceMaterialAt`".
- `VOLUME_CHUNK_FORMAT_VERSION = 1`: version byte in serialized chunk buffers.
- `VolumeChunkKey`: `{ readonly cs: number; readonly cu: number; readonly ch: number }`
  with canonical integer helper `chunkKeyAt(ctx, ts0, s, u, h): VolumeChunkKey` wrapping
  `cs` via `floorMod(..., ctx.tilesAround0 * 4)` and `cu = Math.floor(u / 16)`,
  `ch = Math.floor(h / 16)`, plus collision-free string or packed key helper.
- `VolumeSample`: `{ densityM: number; material: MaterialId }` (writable scratch target
  accepted on hot-path helper to avoid per-sample allocation).
- `VolumeBrushOp`:
  - `{ readonly kind: 'dig'; readonly centre: RingPos; readonly radiusM: number; readonly strength?: number }`
  - `{ readonly kind: 'fill'; readonly centre: RingPos; readonly radiusM: number; readonly material: MaterialId; readonly strength?: number }`
  - `{ readonly kind: 'flatten'; readonly centre: RingPos; readonly radiusM: number; readonly targetHM: number; readonly strength?: number }`
  - `{ readonly kind: 'smooth'; readonly centre: RingPos; readonly radiusM: number; readonly strength?: number }`
- `VolumeEditResult`:
  `{ readonly touched: readonly VolumeChunkKey[]; readonly hitFoundation: boolean; readonly clampedVoxels: number }`.
- `PaddedChunkField`:
  `{ readonly key: VolumeChunkKey; readonly size: number; readonly sdf: Int8Array; readonly material: Uint8Array; readonly hasEdits: boolean }`.
  Row-major stride order is `s` fastest, then `u`, then `h`:
  `idx = (lh * size + lu) * size + ls` for `0 <= ls, lu, lh < size` (`size = VOLUME_CHUNK_VOXELS + 2 * VOLUME_PAD = 18`).

### Pure deterministic base field (`foundation.ts`, `field.ts`)

- `foundationHeightAt(ctx: RingContext, ts0: number, s: number, u: number): number`:
  deterministic sculpted elevation of the unbreakable ring structure in metres, following
  design `10-digging-and-building.md`'s proposed envelope (sediment cover `3–12 m` under
  sea beds at `baseH <= ctx.waterLevelM`, `50–300 m` under plains and lowlands, thickening
  smoothly up to `1,000–2,000 m` beneath mountain bulges and thinning on steep ridges).
  Must clamp strictly `<= groundH` (and drop to `groundH` where `ctx.foundationBandM > 0`
  already exposes the foundation in `classifyMaterial`), wrap identically across `ts0 = 0`,
  and read `baseHeightAt` for the regional envelope plus final `<= groundH` clamp against
  carved `heightAt` when needed (provide `baseFoundationHeightAt` alongside so callers
  that already hold `groundH` do not evaluate terrain twice).
- `subsurfaceMaterialAt(ctx: RingContext, ts0: number, s: number, u: number, h: number, groundH?: number, foundationH?: number): MaterialId`:
  returns `ctx.materialIds.foundation` when `h <= foundationH + 0.5`, the solid surface
  material within the shallow surface skin (`0..2 m` below `groundH`), and
  `ctx.materialIds.rock` down to the foundation. Because `materialAt` returns
  `ctx.materialIds.water` for submerged sea, lake, and river beds
  (`packages/worldgen/src/terrain/layers.ts:312-320`), substitute `ctx.materialIds.sand`
  whenever `materialAt` yields `ctx.materialIds.water` (via an exported
  `solidSurfaceMaterial` helper) so solid terrain voxels never carry the `water` material
  id; water occupancy remains governed separately by `waterLevelM` / `waterAt`.
- `baseDensityAt(ctx: RingContext, ts0: number, s: number, u: number, h: number): number`:
  returns `heightAt(ctx, ts0, s, u) - h` (positive solid below ground, negative air above,
  exact zero on the generated height field). Leave a clear composition seam above
  `foundationHeightAt` for future cave carving (`16-caves-and-underground.md`).
- `quantiseSdf(densityM: number): number` and `dequantiseSdf(q: number): number`: linear
  round-trip between `[-VOLUME_BAND_M, VOLUME_BAND_M]` and integer `[-127, 127]` (clamping
  `NaN` safely to `0`).

### Sparse edit store and codec (`store.ts`, `codec.ts`)

- `createVolumeStore(ctx: RingContext): VolumeStore`:
  - `readonly editedChunkCount: number`
  - `readonly byteLength: number`
  - `hasChunk(key: VolumeChunkKey): boolean`
  - `listEditedChunks(): VolumeChunkKey[]`
  - `applyBrush(op: VolumeBrushOp): VolumeEditResult`: stamps spherical falloff edits
    (`dig`, `fill`, `flatten`, `smooth`) strictly across intersecting chunks wrapping
    cleanly across `cs = 0` (`ts0 = 0`). Rejects non-finite coordinates or non-positive
    radii without mutating state. Clamps every voxel at or below `foundationHeightAt` to
    solid (`sdf >= quantiseSdf(foundationH - voxelH)`) and records `hitFoundation = true`
    and the `clampedVoxels` count whenever a dig/flatten/smooth attempt tries to remove
    foundation. Lazily allocates `materialOverride: Uint8Array(4096)` (filled with
    `VOLUME_MATERIAL_INHERIT`) only when a `fill` op writes a non-inherited material (never
    permitting `ctx.materialIds.foundation` to be placed arbitrarily as an unbreakable wall
    by player `fill`, unless explicitly overridden in tests — rejects or clamps to `rock`).
    Auto-prunes any touched chunk whose 4,096 `sdf` values all match the quantised base
    field and whose materials all match `VOLUME_MATERIAL_INHERIT`, returning `byteLength`
    to `0` when an excavation is fully restored.
  - `deleteChunk(key: VolumeChunkKey): boolean` and `clear(): void`
  - `packChunk(key: VolumeChunkKey): ArrayBuffer` and `unpackChunk(buf: ArrayBuffer): VolumeChunkKey`:
    versioned little-endian binary codec storing `version` (`u8`), `flags` (`u8`, bit 0 =
    has material overrides), `cs` (`f64` or `u32`/`u32` safe exact integer covering great
    rings), `cu` (`i32`), `ch` (`i32`), reserved header padding (4-byte aligned), `sdf`
    (`i8[4096]`), and optional `materialOverride` (`u8[4096]`). `unpackChunk` validates byte
    length, version, coordinate finiteness/range (wrapping `cs` strictly inside
    `[0, tilesAround0 * 4)`), and throws `RangeError` on malformed inputs without mutating
    the store; re-clamps decoded `sdf` against the unbreakable foundation so tampered
    payloads cannot punch holes into space.
- `sampleVolumeInto(ctx: RingContext, store: VolumeStore, ts0: number, s: number, u: number, h: number, out: VolumeSample): VolumeSample`:
  returns the exact analytic base density `baseD = heightAt(ctx, ts0, s, u) - h` and
  `subsurfaceMaterialAt` in `O(1)` without heap allocation whenever `store` is empty or
  none of the 8 voxel corners of the enclosing cell are modified (including unedited areas
  inside an allocated chunk edited elsewhere). When 1–8 enclosing corners differ from
  `quantiseSdf(groundH - voxelH)`, computes the trilinear stored narrow-band density
  `dTrilin` across wrapped corners (including `ts0 = 0`) and blends $C^0$-continuously
  via `w = trilinear(editedMask)` (`baseD + w * (dTrilin - baseD)`), clamping solid
  against `foundationHeightAt` whenever `w > 0`. This preserves zero quantisation jump on
  steep unedited slopes (e.g. `H(u) = 8u`) across sampling-path boundaries while keeping
  deep cavities (`|baseD| >> VOLUME_BAND_M`) exact inside `[-VOLUME_BAND_M, VOLUME_BAND_M]`.
- `fillPaddedChunk(ctx: RingContext, store: VolumeStore, key: VolumeChunkKey, out?: PaddedChunkField, opts?: { readonly spanVoxels?: number; readonly lod?: 0 | 1 }): PaddedChunkField`:
  caches the padded column `(groundH, foundationH, solidSurfaceMat)` slice once per call
  and fills `sdf` (`size³`, positive-solid) and `material` (`size³`,
  `size = spanVoxels + 2 * VOLUME_PAD`, never `water`) at sample spacing
  `VOLUME_VOXEL_M << (opts?.lod ?? 0)` seamlessly across chunk edges and `ts0 = 0`,
  reusing `out` when provided with matching dimensions. Default `spanVoxels = 16, lod = 0`
  (`18³`, `16 m` interior span). For `m2-digging-mesh`'s `32 m` meshed block footprint,
  pass `spanVoxels = 32, lod = 0` (`34³`, `1 m` stride) for near LOD and
  `spanVoxels = 16, lod = 1` (`18³`, `2 m` stride) for far LOD so origin and physical
  `32 m` extent remain unchanged when switching LOD (passing `spanVoxels = 32, lod = 1`
  spans `64 m` instead).

### Terrain service adapters (`ground.ts`, `raycast.ts`)

- `groundWithVolume(ctx: RingContext, store: VolumeStore, base?: Ground): Ground`:
  delegates straight to `base ?? groundFor(ctx)` when `store.editedChunkCount === 0` or the
  query/swept capsule AABB touches no edited chunk column/range; inside edited regions,
  resolves capsule clearance and normals against `sampleVolumeInto` gradients so players
  can walk into shafts, under overhangs, and rest cleanly on the exposed ring foundation.
- `raycastVolume(ctx: RingContext, store: VolumeStore, start: RingPos, dir: readonly [number, number, number], maxDistM: number): RaycastHit`:
  delegates to `raycastGround` when untouched or along segments outside edited chunk bounds;
  sphere-traces with bisection refinement across intersected edited chunks, returning hit
  position, distance, and `subsurfaceMaterialAt` / override material (stopping on
  `ctx.materialIds.foundation` at the bottom of a shaft).

## Steps

1. **Tests first** (`packages/worldgen/src/volume/volume.test.ts`):
   - Determinism: identical `RingContext` and brush sequence yield byte-identical
     `packChunk` buffers across separate stores.
   - Untouched invariant and boundary continuity: `sampleVolumeInto` matches
     `heightAt(ctx, ts0, s, u) - h` and `editedChunkCount === 0` / `byteLength === 0` for
     unedited queries; `fillPaddedChunk` reports `hasEdits: false`; submerged terrain
     classifies as solid sediment (`sand`/`rock`/`foundation`), never
     `ctx.materialIds.water`; an unrelated edit in one corner of a `16³` chunk preserves
     exact analytic `heightAt - h` at unedited cells in the same chunk with $C^0$
     continuity across edited-to-untouched chunk faces.
   - Foundation invariants across all five ring presets (`small`, `bishop`, `tuned`,
     `great`, `orbital`) and ring conditions (`pristine`, `weathered`, `failing`,
     `wrecked`): `foundationHeightAt <= heightAt` everywhere sampled; depth lies within
     design 10's envelope for sea beds, lowlands, and mountains; digging directly at and
     below `foundationHeightAt` sets `hitFoundation: true`, preserves solid density below
     `foundationHeightAt`, and exposes `ctx.materialIds.foundation`.
   - Brush operations (`dig`, `fill`, `flatten`, `smooth`): carving a sphere flips core
     voxels negative while leaving voxels outside `radiusM + VOLUME_VOXEL_M` untouched;
     crossing chunk edges and wrapping across the `ts0 = 0` seam updates both neighbour
     chunks seamlessly with matching `fillPaddedChunk` ghost-apron samples; filling back to
     base auto-prunes the chunk (`editedChunkCount === 0`, `byteLength === 0`); invalid
     inputs (`NaN`, `radiusM <= 0`) are ignored safely.
   - Binary codec round-trip: `packChunk` → `unpackChunk` preserves bytes and sampled
     densities/materials identically, throws `RangeError` on truncated/oversized/wrong-version
     buffers without corrupting state, and re-clamps tampered sub-foundation voxels solid.
   - `groundWithVolume` and `raycastVolume`: untouched paths agree with `groundFor` and
     `raycastGround`; a vertical ray down a dug hole hits the new pit floor (or foundation);
     a ray into a horizontal tunnel hits the back wall and a capsule enters beneath an
     overhang without snapping upward to the untouched roof height field.
   - Ring-scale safety: edits near `ts0 = ctx.tilesAround0 - 1` wrapping into `ts0 = 0` on
     `presets.great` preserve full centimetre resolution without float64 precision loss.
2. Implement `foundation.ts` and `field.ts`.
3. Implement `store.ts` and `codec.ts`.
4. Implement `ground.ts` and `raycast.ts`.
5. Export the public symbols cleanly from `packages/worldgen/src/volume/index.ts` and add
   re-export lines to `packages/worldgen/src/index.ts`.
6. Record provisional budget measurements (printing median timings in tests and failing
   only at `10×` budget per `AGENTS.md` rule 9) in `docs/log/YYYY-MM-DD-m2-digging-volume.md`:
   - Untouched `sampleVolumeInto` overhead over `heightAt`: target `<= 0.5 µs` median.
   - `foundationHeightAt`: target `<= 2 µs` median.
   - `applyBrush` (`radiusM = 4 m`): target `<= 2 ms` median.
   - `fillPaddedChunk` (`18³`, reusing `out`): target `<= 1.5 ms` median.
   - Memory per edited chunk: `<= 8.5 KiB` (`4,096 B` `sdf` + optional `4,096 B` material).

## Definition of done

- All tests in `packages/worldgen/src/volume/volume.test.ts` pass in Node (and existing
  `@arcward/worldgen` checks remain untouched and green).
- `node tools/check/src/cli.ts` passes, confirming layer boundaries and strict determinism
  (zero forbidden `Math.*` / clock calls under `packages/worldgen/src/volume/**`).
- `biome check` and `@arcward/worldgen` `tsc --noEmit` pass with zero errors or warnings.
- Measured timings and per-chunk memory footprint are logged in
  `docs/log/YYYY-MM-DD-m2-digging-volume.md` (with a note that this is a pure worldgen
  library task; visible on-screen output behind `?flags=digging` arrives with
  `m2-digging-mesh` and the render/sim wiring tasks).
- No edits to `packages/core/**`, `packages/render/**`, `packages/sim/**`, or
  `pnpm-lock.yaml`; `/r/...` untouched paths remain zero-allocation and behaviourally
  identical.

## Out of scope

- Shared `@arcward/core` contracts (`GenJob` / `MainToSim` digging messages and permanent
  `BUDGETS` entries) — separate additive `contract-digging` task.
- Smooth volume isosurface extraction and boundary seam skirts/stitching against M1
  height-field LOD tiles — `m2-digging-mesh`.
- GPU chunk mesh upload, triplanar subsurface shading, and distant simplified meshes of
  large excavations — `render-digging`.
- Interactive tool input, sim brush dispatch, rate limits, undo stack, particles/debris,
  and audio feedback — `sim-digging` (wired behind `apps/web/src/flags/digging.ts`).
- Natural caves, tunnels, sinkholes, undercroft vaults, and starwells — future M2 cave
  tasks implementing `docs/design/16-caves-and-underground.md` via the `baseDensityAt`
  seam.
- Water flooding into excavated basins — follow-up extending `docs/design/35-water.md`.
- Additional subsurface `@arcward/content` materials (`soil`, `subsoil`, builder layer)
  and harvested resource items — M5 survival.
- Persistent saves, `/w/<ring>/...` worlds, and multiplayer edit replication — M4 Durable
  Object regions (`docs/design/22-multiplayer.md`).
- Modular placed building parts and blueprints — M5 building
  (`docs/design/10-digging-and-building.md`).
