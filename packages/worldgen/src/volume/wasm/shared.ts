// Shared deterministic xxHash32, interleaved gradient-table, and base64 helpers
// for @arcward/worldgen sparse volume WASM runtimes (Design 64 / 70, Refs #5376).
import { dcos, dsin } from '@arcward/detmath';
import { LOCAL_GAIN, TERRAIN_OCTAVES } from '../../context/ring-context.ts';

export const MAX_PROVINCE_STYLES = 64;
export const BUILDER_OCTAVE_COUNT = 3;
export const BUILDER_NORM = 1.75; // 1 + 0.5 + 0.25
export const FOUNDATION_NOISE_SALT = 0x5f3759df;
export const FOUNDATION_NOISE_OCTAVES = 3;

// xxHash32 constants matching @arcward/rng & @arcward/noise bit-for-bit.
const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

/** Initial xxHash32 seed accumulator matching `@arcward/rng`. */
export function hashSeed(seed32: number): number {
  return (seed32 + P5 + 8) | 0;
}

function hashLane(h: number, v: number): number {
  const next = (h + Math.imul(v, P3)) | 0;
  return Math.imul((next << 17) | (next >>> 15), P4);
}

function hashY(h: number, y: number): number {
  let acc = hashLane(h, y);
  acc ^= acc >>> 15;
  acc = Math.imul(acc, P2);
  acc ^= acc >>> 13;
  acc = Math.imul(acc, P3);
  acc ^= acc >>> 16;
  return acc >>> 0;
}

/** Precomputed xxHash32 start state for `octaveIndex` under `seed32`. */
export function octaveStartH0(seed32: number, octaveIndex: number): number {
  const octSeed = hashY(hashLane(hashSeed(seed32 | 0), octaveIndex), OCTAVE_TAG) | 0;
  return hashSeed(octSeed);
}

/** Total octave amplitude norm matching `@arcward/noise` `fbm2` / `ridged2` bit-for-bit. */
export const LOCAL_OCTAVE_NORM = (() => {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    norm += amp;
    amp *= LOCAL_GAIN;
  }
  return norm;
})();

/** Decodes base64 WASM payload into a fresh `Uint8Array<ArrayBuffer>`. */
export function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Populates 16-byte-aligned interleaved `[gx0, gy0, gx1, gy1, ...]` gradient table (`512` f64s). */
export function populateInterleavedGradTables(gxy: Float64Array): void {
  const gradLen = Math.SQRT2;
  for (let i = 0; i < 256; i++) {
    const a = (i * 2 * Math.PI) / 256;
    gxy[i * 2] = dcos(a) * gradLen;
    gxy[i * 2 + 1] = dsin(a) * gradLen;
  }
}
