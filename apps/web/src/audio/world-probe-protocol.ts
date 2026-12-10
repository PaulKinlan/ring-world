// Compact transferable protocol between main-thread `soundscape-boot` and the dedicated
// `audio-world-probe` Web Worker (Rank #4: zero `@arcward/worldgen` on the bare `/` main thread).
import type { FootstepMaterial } from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import type { WorldAcousticProbe } from './world-probe.ts';

/** Number of Float64 slots packed in a single transferred probe result (`112 B`). */
export const AUDIO_PROBE_PACKED_FLOATS = 14;

const FOOTSTEP_MATERIAL_LIST: readonly FootstepMaterial[] = [
  'grass',
  'sand',
  'rock',
  'snow',
  'water',
  'foundation',
  'metal',
];

export interface MutableWorldAcousticProbe {
  groundH: number;
  submerged: number;
  waterProximity: number;
  waterFlow: number;
  waterPan: number;
  waterfallProximity: number;
  waterfallPan: number;
  shelter: number;
  cliffEcho: number;
  foliageRustle: number;
  biomeChorus: number;
  wetness: number;
  surfaceMaterial: FootstepMaterial;
}

export function createMutableAcousticProbe(): MutableWorldAcousticProbe {
  return {
    groundH: 0,
    submerged: 0,
    waterProximity: 0,
    waterFlow: 0.2,
    waterPan: 0,
    waterfallProximity: 0,
    waterfallPan: 0,
    shelter: 0,
    cliffEcho: 0,
    foliageRustle: 0,
    biomeChorus: 0,
    wetness: 0,
    surfaceMaterial: 'grass',
  };
}

export type AudioProbeWorkerRequest =
  | {
      readonly type: 'ring';
      readonly ringGen: number;
      readonly spec: RingSpec;
    }
  | {
      readonly type: 'probe';
      readonly ringGen: number;
      readonly seq: number;
      readonly ts0: number;
      readonly s: number;
      readonly u: number;
      readonly h: number;
      readonly yawRad: number;
      readonly airDensity: number;
      readonly airThicknessM: number;
    };

export interface AudioProbeWorkerResponse {
  readonly type: 'result';
  readonly ringGen: number;
  readonly seq: number;
  readonly hasProbe: boolean;
  /** Packed 14-Float64 buffer (`112 B`), transferred zero-copy from worker to main thread. */
  readonly packed: ArrayBuffer;
}

export function encodeFootstepMaterialId(material: FootstepMaterial): number {
  const idx = FOOTSTEP_MATERIAL_LIST.indexOf(material);
  return Math.max(idx, 0);
}

export function decodeFootstepMaterialId(id: number): FootstepMaterial {
  if (!Number.isFinite(id)) return 'grass';
  const idx = Math.trunc(id);
  return FOOTSTEP_MATERIAL_LIST[idx] ?? 'grass';
}

/** Packs `probe` and `hallResonance` into a transferable `Float64Array(14)`. */
export function packAcousticProbeResult(
  probe: Readonly<WorldAcousticProbe> | undefined,
  hallResonance: number,
  out: Float64Array = new Float64Array(AUDIO_PROBE_PACKED_FLOATS),
): Float64Array {
  if (probe) {
    out[0] = probe.groundH;
    out[1] = probe.submerged;
    out[2] = probe.waterProximity;
    out[3] = probe.waterFlow;
    out[4] = probe.waterPan;
    out[5] = probe.waterfallProximity;
    out[6] = probe.waterfallPan;
    out[7] = probe.shelter;
    out[8] = probe.cliffEcho;
    out[9] = probe.foliageRustle;
    out[10] = probe.biomeChorus;
    out[11] = probe.wetness;
    out[12] = encodeFootstepMaterialId(probe.surfaceMaterial);
  } else {
    out.fill(0);
  }
  out[13] = Number.isFinite(hallResonance) ? hallResonance : 0;
  return out;
}

/**
 * Unpacks a transferred 14-Float64 `ArrayBuffer` into preallocated `outProbe` with zero
 * object allocations, returning `hallResonance`.
 */
export function unpackAcousticProbeResult(
  packed: ArrayBuffer,
  outProbe: MutableWorldAcousticProbe,
): number {
  if (!packed || packed.byteLength < AUDIO_PROBE_PACKED_FLOATS * 8) return 0;
  const view = new Float64Array(packed, 0, AUDIO_PROBE_PACKED_FLOATS);
  outProbe.groundH = view[0] ?? 0;
  outProbe.submerged = view[1] ?? 0;
  outProbe.waterProximity = view[2] ?? 0;
  outProbe.waterFlow = view[3] ?? 0.2;
  outProbe.waterPan = view[4] ?? 0;
  outProbe.waterfallProximity = view[5] ?? 0;
  outProbe.waterfallPan = view[6] ?? 0;
  outProbe.shelter = view[7] ?? 0;
  outProbe.cliffEcho = view[8] ?? 0;
  outProbe.foliageRustle = view[9] ?? 0;
  outProbe.biomeChorus = view[10] ?? 0;
  outProbe.wetness = view[11] ?? 0;
  outProbe.surfaceMaterial = decodeFootstepMaterialId(view[12] ?? 0);
  const hall = view[13] ?? 0;
  return Number.isFinite(hall) ? hall : 0;
}
