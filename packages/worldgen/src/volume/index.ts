// Public exports for M2 sparse editable terrain volumes (docs/tasks/m2-digging-volume.md).
export {
  type DecodedVolumeChunk,
  decodeVolumeChunk,
  encodeVolumeChunk,
  VOLUME_CHUNK_FLAG_MATERIAL,
  VOLUME_CHUNK_HEADER_BYTES,
} from './codec.ts';
export { baseDensityAt, fillPaddedChunk, sampleVolumeInto } from './field.ts';
export {
  baseFoundationHeightAt,
  FOUNDATION_MOUNTAIN_COVER_MAX_M,
  FOUNDATION_PLAIN_COVER_MAX_M,
  FOUNDATION_PLAIN_COVER_MIN_M,
  FOUNDATION_SEA_COVER_MAX_M,
  FOUNDATION_SEA_COVER_MIN_M,
  FOUNDATION_SHELL_MARGIN_M,
  foundationHeightAt,
  SURFACE_SKIN_DEPTH_M,
  solidSurfaceMaterial,
  subsurfaceMaterialAt,
} from './foundation.ts';
export { groundWithVolume } from './ground.ts';
export { raycastVolume } from './raycast.ts';
export { createVolumeStore } from './store.ts';
export {
  chunkKeyAt,
  chunkKeyId,
  chunkOriginS,
  chunksAround0,
  columnKeyId,
  dequantiseSdf,
  normaliseSU,
  type PaddedChunkField,
  type PaddedChunkOptions,
  paddedIndex,
  quantiseSdf,
  VOLUME_BAND_M,
  VOLUME_CHUNK_CELL_COUNT,
  VOLUME_CHUNK_FORMAT_VERSION,
  VOLUME_CHUNK_SPAN_M,
  VOLUME_CHUNK_VOXELS,
  VOLUME_CHUNKS_PER_TILE,
  VOLUME_MATERIAL_INHERIT,
  VOLUME_PAD,
  VOLUME_SDF_MAX,
  VOLUME_VOXEL_M,
  type VolumeBrushOp,
  type VolumeChunkKey,
  type VolumeChunkRecord,
  type VolumeColumnSpan,
  type VolumeEditResult,
  type VolumeSample,
  type VolumeStore,
  voxelIndex,
  voxelOriginS,
  voxelsAround0,
} from './types.ts';
