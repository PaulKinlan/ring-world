// 3D models: source meshes, the runtime file layout, the manifest, draw instances, worldgen
// placement and limits. Decision 2026-12-09-own-renderer-for-models: our own WebGPU renderer
// and our own loader, no engine. No colour is stored in any model (decision
// 2026-12-08-hybrid-surface-textures): looks come from the material id and the province palette.
import type { RingPos, TileKey } from './coords.ts';

/** `<kind>/<name>`, lower case, for example `craft/flycycle`. Stable across builds. */
export type ModelId = string;

export type ModelKind = 'prop' | 'ruin' | 'station' | 'craft';
/** Stored in files and instance data. Never renumber; add new kinds at the end. */
export const MODEL_KIND_IDS = { prop: 0, ruin: 1, station: 2, craft: 3 } as const satisfies Record<
  ModelKind,
  number
>;
export const MODEL_KINDS: readonly ModelKind[] = ['prop', 'ruin', 'station', 'craft'];

/**
 * What a generator script returns and the import tool reads. Metres, right-handed, +y is up
 * (the ring's +h), origin at the centre of the model's base. Triangle list, counter-clockwise
 * front faces. One material id per vertex, 0 .. maxMaterials - 1.
 */
export interface SourceMesh {
  positions: Float32Array; // xyz per vertex
  normals: Float32Array; // xyz per vertex, unit length
  uvs: Float32Array; // uv per vertex, 0..1
  materialIds: Uint8Array; // one per vertex
  indices: Uint32Array;
}

export interface ModelBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
  /** Radius in metres of the sphere about the origin that holds every vertex. */
  radius: number;
}

/** One level of detail: a range of the model's index buffer. Level 0 is the finest. */
export interface ModelLodRange {
  firstIndex: number;
  indexCount: number;
}

/** A level of detail in the manifest: drawn while the camera is nearer than `maxDistanceM`. */
export interface ModelLod extends ModelLodRange {
  maxDistanceM: number;
}

/** Levels of detail in every runtime file. */
export const MODEL_LOD_COUNT = 3;

/** Bytes per vertex in `masks`, and what each byte holds (0..255). */
export const MODEL_MASK_BYTES = 4;
export const MODEL_MASK = { materialId: 0, ambientOcclusion: 1, edgeWear: 2, spare: 3 } as const;

/**
 * The vertex buffer of a runtime model file, interleaved. The import tool writes it and the
 * render pass binds it unchanged. `normalOct` is an octahedral-encoded unit normal; `uv` is
 * 0..1 as unorm16. Formats are WebGPU vertex format names.
 */
export const MODEL_VERTEX_LAYOUT = {
  strideBytes: 24,
  attributes: [
    { name: 'position', format: 'float32x3', offset: 0, shaderLocation: 0 },
    { name: 'normalOct', format: 'snorm16x2', offset: 12, shaderLocation: 1 },
    { name: 'uv', format: 'unorm16x2', offset: 16, shaderLocation: 2 },
    { name: 'masks', format: 'unorm8x4', offset: 20, shaderLocation: 3 },
  ],
} as const;

/**
 * What the runtime reader returns: the file's arrays split out, ready to upload. All levels
 * of detail share the vertex arrays; `lods` are ranges of `indices`.
 */
export interface DecodedModel {
  positions: Float32Array; // xyz per vertex
  normalsOct: Int16Array; // 2 per vertex
  uvs: Uint16Array; // 2 per vertex
  masks: Uint8Array; // MODEL_MASK_BYTES per vertex
  indices: Uint32Array | Uint16Array;
  lods: readonly ModelLodRange[];
  boundsM: ModelBounds;
}

/**
 * The material names every renderer build knows from the start. The set is open: a model
 * may name others, and the renderer's material table decides how each name looks (an
 * unknown name draws as `primary`). Never remove or rename one.
 */
export const MODEL_BASE_MATERIALS = [
  'primary', // main painted or finished body
  'secondary', // second body colour, panels, bands
  'accent', // strong colour, used sparingly
  'metal', // bare structural metal
  'trim', // dark trim, seals, grips
  'stone', // stone, ceramic, cast material
  'marking', // glyphs, stripes, painted markings
  'glass', // glass, lenses, dark polished panels
] as const;

/** A material name: lower-case letters, digits and single inner hyphens, 1 to 32 long. */
export type ModelMaterialName = string;

const MATERIAL_NAME = /^[a-z](?:[a-z0-9]|-(?=[a-z0-9])){0,31}$/;
export function isModelMaterialName(name: string): boolean {
  return MATERIAL_NAME.test(name);
}

export const MODEL_MANIFEST_VERSION = 1;

export interface ModelEntry {
  id: ModelId;
  kind: ModelKind;
  /** File name beside the manifest, with a content hash in it so it can be cached for ever. */
  file: string;
  bytes: number;
  vertexCount: number;
  lods: readonly ModelLod[];
  boundsM: ModelBounds;
  /**
   * This model's own material names: `materials[i]` names the material of the id `i` in
   * this model's `masks` (decision 2026-12-09-per-model-material-names). Ids mean nothing
   * across models. Each name passes `isModelMaterialName`. At most `maxMaterials`.
   */
  materials: readonly ModelMaterialName[];
}

/** The list of published models. An instance's model index is an index into `models`. */
export interface ModelManifest {
  version: typeof MODEL_MANIFEST_VERSION;
  models: readonly ModelEntry[];
}

/** Floats per drawn model instance, and the offset of each. Positions are camera-relative metres. */
export const MODEL_INSTANCE_STRIDE = 8;
export const MODEL_INSTANCE_FIELD = {
  x: 0,
  y: 1,
  z: 2,
  yaw: 3,
  scale: 4,
  /** Index into ModelManifest.models. */
  modelIndex: 5,
  /** 0..1, picks weathering and palette variation. */
  tintSeed: 6,
  /** 0..1, for fading in and out at the draw distance. */
  fade: 7,
} as const;

/** One placed model, as worldgen returns it. The renderer picks a model of this kind by seed. */
export interface ModelSite {
  modelKind: ModelKind;
  pos: RingPos;
  yawRad: number;
  scale: number;
  /** Unsigned 32-bit integer; the same place always gives the same seed. */
  seed: number;
}

export interface ModelSites {
  key: TileKey;
  sites: ModelSite[];
}

export interface ModelLimits {
  /** Most triangles at each level of detail, finest first. */
  maxTrianglesPerLod: readonly [number, number, number];
  maxMaterials: number;
  /** Largest runtime file. */
  maxFileBytes: number;
}

const MIB = 1024 * 1024;
/** The import tool refuses a model over these. */
export const MODEL_LIMITS: Readonly<Record<ModelKind, ModelLimits>> = {
  prop: { maxTrianglesPerLod: [4000, 1000, 250], maxMaterials: 8, maxFileBytes: MIB },
  ruin: { maxTrianglesPerLod: [12000, 3000, 600], maxMaterials: 8, maxFileBytes: MIB },
  station: { maxTrianglesPerLod: [20000, 5000, 1000], maxMaterials: 8, maxFileBytes: MIB },
  craft: { maxTrianglesPerLod: [15000, 4000, 800], maxMaterials: 8, maxFileBytes: MIB },
};
