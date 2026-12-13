// Per-ring species-keyed GPU mesh atlas for modular parametric fauna (`#5675`).
// Manages up to `MAX_FAUNA_SPECIES_SLOTS = 32` resident species keyed by `(speciesId, genomeHash)`,
// maps `bodyPlan -> skinLayer` for Wave 39 `#5648` `@group(3)` tintable UV skins, supports
// `?flags=no-modular-fauna` graceful fallback to legacy 5-plan meshes, and allocates zero
// objects per frame during warm `resolveSlot()` lookups inside `FaunaPass.encode()`.
import type { RingKey } from '@arcward/core';
import { assembleModularFaunaMesh, type ModularFaunaMesh } from './modular/assemble.ts';
import {
  FAUNA_PLAN_ID,
  type FaunaBodyPlan,
  type FaunaLodLevel,
  type FaunaMeshRange,
  type FaunaSpeciesRenderSpec,
} from './types.ts';

/** Maximum simultaneously resident synthesized species GPU slots per ring. */
export const MAX_FAUNA_SPECIES_SLOTS = 32;

/** Escape-hatch feature flag restoring the 5 legacy static archetype meshes (`?flags=no-modular-fauna`). */
export const NO_MODULAR_FAUNA_FLAG = 'no-modular-fauna';

/** Alias for `FaunaSpeciesRenderSpec` (which now carries optional `#5671` `morphology`). */
export type ModularFaunaSpeciesSpec = FaunaSpeciesRenderSpec;

/** Resident GPU mesh slot for a single synthesized fauna species across all 3 LODs. */
export interface ModularSpeciesSlot {
  readonly speciesId: number;
  readonly genomeHash: number;
  readonly bodyPlan: FaunaBodyPlan;
  readonly planId: number;
  /** Wave 39 `#5648` `@group(3)` tintable UV skin texture-array layer (`0..4`). */
  readonly skinLayer: number;
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly lodRanges: readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
  readonly triCounts: readonly [number, number, number];
  readonly gpuBytes: number;
}

/** Diagnostic counters for `ModularFaunaAtlas` telemetry, tests, and GPU residency tracking. */
export interface ModularFaunaAtlasStats {
  readonly activeSlots: number;
  readonly totalCompiles: number;
  readonly totalCacheHits: number;
  readonly totalGpuBytes: number;
  readonly activeRingKey: RingKey | null;
  readonly disabledByFlag: boolean;
}

// Headless-safe WebGPU GPUBufferUsage fallbacks matching `pass.ts`.
const GPU_BUFFER_USAGE_COPY_DST = 0x8;
const GPU_BUFFER_USAGE_INDEX = 0x10;
const GPU_BUFFER_USAGE_VERTEX = 0x20;

function gpuBufferUsageBits(): { VERTEX: number; INDEX: number; COPY_DST: number } {
  const u = (
    globalThis as {
      GPUBufferUsage?: { VERTEX?: number; INDEX?: number; COPY_DST?: number };
    }
  ).GPUBufferUsage;
  return {
    VERTEX: u?.VERTEX ?? GPU_BUFFER_USAGE_VERTEX,
    INDEX: u?.INDEX ?? GPU_BUFFER_USAGE_INDEX,
    COPY_DST: u?.COPY_DST ?? GPU_BUFFER_USAGE_COPY_DST,
  };
}

/** Maps a creature's canonical body plan onto Wave 39 `#5648` tintable UV skin array layer `0..4`. */
export function skinLayerForBodyPlan(bodyPlan: FaunaBodyPlan): number {
  return FAUNA_PLAN_ID[bodyPlan];
}

/**
 * Resolves whether modular fauna assembly is enabled given the active runtime flag set.
 * Enabled by default whenever `?flags=no-modular-fauna` is not set.
 */
export function isModularFaunaEnabled(activeFlags?: ReadonlySet<string>): boolean {
  return !(activeFlags?.has(NO_MODULAR_FAUNA_FLAG) ?? false);
}

/**
 * Per-ring GPU atlas compiling and caching modular `MorphologyGenome` species meshes.
 * Warm `resolveSlot(speciesId)` / `resolveLodRange(speciesId, lod)` lookups perform direct
 * flat array indexing with zero heap allocations per frame.
 */
export class ModularFaunaAtlas {
  readonly #device: GPUDevice;
  readonly #slotsBySpeciesId: (ModularSpeciesSlot | null)[] = new Array<ModularSpeciesSlot | null>(
    MAX_FAUNA_SPECIES_SLOTS,
  ).fill(null);
  readonly #compiledByHash = new Map<number, ModularFaunaMesh>();
  #activeRingKey: RingKey | null = null;
  #activeSlotCount = 0;
  #totalCompiles = 0;
  #totalCacheHits = 0;
  #totalGpuBytes = 0;
  #disabledByFlag = false;

  constructor(device: GPUDevice, opts: { readonly disabledByFlag?: boolean } = {}) {
    this.#device = device;
    this.#disabledByFlag = opts.disabledByFlag === true;
  }

  /** True when at least one synthesized modular species slot is active and not disabled by flag. */
  get hasActiveSlots(): boolean {
    return !this.#disabledByFlag && this.#activeSlotCount > 0;
  }

  /** Toggles `?flags=no-modular-fauna` fallback mode at runtime (destroying active GPU slots when disabled). */
  setDisabledByFlag(disabled: boolean): void {
    if (this.#disabledByFlag === disabled) return;
    this.#disabledByFlag = disabled;
    if (disabled) this.clearSlots();
  }

  /**
   * Synchronizes the atlas with an incoming ring's species list:
   * - Destroys prior GPU buffers whenever `ringKey` changes (zero VRAM leak across ring hops).
   * - Lazily compiles & uploads any species carrying `morphology` up to `MAX_FAUNA_SPECIES_SLOTS`.
   * - Deduplicates matching `(speciesId, genomeHash)` slots and reuses compiled CPU meshes by hash.
   */
  syncRingSpecies(ringKey: RingKey, species: readonly ModularFaunaSpeciesSpec[]): void {
    if (this.#activeRingKey !== ringKey) {
      this.clearSlots();
      this.#compiledByHash.clear();
      this.#activeRingKey = ringKey;
    }
    if (this.#disabledByFlag) return;

    const usage = gpuBufferUsageBits();
    for (let i = 0; i < species.length; i++) {
      const sp = species[i];
      if (!sp?.morphology) continue;
      const sid = sp.id;
      if (!Number.isInteger(sid) || sid < 0 || sid >= MAX_FAUNA_SPECIES_SLOTS) continue;

      const existing = this.#slotsBySpeciesId[sid];
      if (existing !== null && existing !== undefined) {
        if (existing.genomeHash === sp.morphology.genomeHash) {
          this.#totalCacheHits++;
          continue;
        }
        this.#destroySlot(sid);
      }

      const hash = sp.morphology.genomeHash;
      let mesh = this.#compiledByHash.get(hash);
      if (mesh === undefined) {
        mesh = assembleModularFaunaMesh(sp.morphology);
        this.#compiledByHash.set(hash, mesh);
        this.#totalCompiles++;
      } else {
        this.#totalCacheHits++;
      }

      const vertBytes = mesh.vertices.byteLength;
      const idxBytes = mesh.indices.byteLength;
      const vertexBuffer = this.#device.createBuffer({
        label: `fauna-modular-vb-s${sid}-${hash.toString(16)}`,
        size: vertBytes,
        usage: usage.VERTEX | usage.COPY_DST,
      });
      const indexBuffer = this.#device.createBuffer({
        label: `fauna-modular-ib-s${sid}-${hash.toString(16)}`,
        size: idxBytes,
        usage: usage.INDEX | usage.COPY_DST,
      });
      this.#device.queue.writeBuffer(
        vertexBuffer,
        0,
        mesh.vertices.buffer,
        mesh.vertices.byteOffset,
        vertBytes,
      );
      this.#device.queue.writeBuffer(
        indexBuffer,
        0,
        mesh.indices.buffer,
        mesh.indices.byteOffset,
        idxBytes,
      );

      const gpuBytes = vertBytes + idxBytes;
      this.#slotsBySpeciesId[sid] = {
        speciesId: sid,
        genomeHash: hash,
        bodyPlan: mesh.bodyPlan,
        planId: mesh.planId,
        skinLayer: skinLayerForBodyPlan(mesh.bodyPlan),
        vertexBuffer,
        indexBuffer,
        lodRanges: mesh.lodRanges,
        triCounts: mesh.triCounts,
        gpuBytes,
      };
      this.#activeSlotCount++;
      this.#totalGpuBytes += gpuBytes;
    }
  }

  /**
   * Zero-allocation O(1) lookup for a compiled species GPU slot (returns `null` when disabled
   * by `?flags=no-modular-fauna` or when the species falls back to legacy 5-plan meshes).
   */
  resolveSlot(speciesId: number): ModularSpeciesSlot | null {
    if (this.#disabledByFlag) return null;
    if (speciesId < 0 || speciesId >= MAX_FAUNA_SPECIES_SLOTS) return null;
    return this.#slotsBySpeciesId[speciesId] ?? null;
  }

  /** Zero-allocation O(1) lookup of a species's draw range for a specific LOD (`0 | 1 | 2`). */
  resolveLodRange(speciesId: number, lod: FaunaLodLevel): FaunaMeshRange | null {
    const slot = this.resolveSlot(speciesId);
    return slot ? slot.lodRanges[lod] : null;
  }

  /** Destroys all uploaded GPU buffers for the current ring (zero VRAM leak on ring switch). */
  clearSlots(): void {
    for (let sid = 0; sid < MAX_FAUNA_SPECIES_SLOTS; sid++) {
      this.#destroySlot(sid);
    }
    this.#activeSlotCount = 0;
    this.#totalGpuBytes = 0;
  }

  /** Releases all GPU buffers and CPU compiled mesh caches. */
  destroy(): void {
    this.clearSlots();
    this.#compiledByHash.clear();
    this.#activeRingKey = null;
  }

  stats(): ModularFaunaAtlasStats {
    return {
      activeSlots: this.#activeSlotCount,
      totalCompiles: this.#totalCompiles,
      totalCacheHits: this.#totalCacheHits,
      totalGpuBytes: this.#totalGpuBytes,
      activeRingKey: this.#activeRingKey,
      disabledByFlag: this.#disabledByFlag,
    };
  }

  #destroySlot(sid: number): void {
    const slot = this.#slotsBySpeciesId[sid];
    if (!slot) return;
    slot.vertexBuffer.destroy();
    slot.indexBuffer.destroy();
    this.#slotsBySpeciesId[sid] = null;
    this.#activeSlotCount = Math.max(0, this.#activeSlotCount - 1);
    this.#totalGpuBytes = Math.max(0, this.#totalGpuBytes - slot.gpuBytes);
  }
}
