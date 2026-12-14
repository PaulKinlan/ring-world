// Shared linear-memory table initialization and xxHash32 helpers for features WASM kernels.
import { dcos, dsin } from '@arcward/detmath';
import { LOCAL_GAIN, type RingContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { resolveTerrainVersion } from '../../terrain/v2.ts';

export const MAX_PROVINCE_STYLES = 64;
const BUILDER_OCTAVE_COUNT = 3;
const BUILDER_GAIN = 0.5;

const P2 = 0x85eb_ca77;
const P3 = 0xc2b2_ae3d;
const P4 = 0x27d4_eb2f;
const P5 = 0x1656_67b1;
const OCTAVE_TAG = 0x6f63_7476;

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

function octaveStartH0(seed32: number, octaveIndex: number): number {
  const octSeed = hashY(hashLane(hashSeed(seed32 | 0), octaveIndex), OCTAVE_TAG) | 0;
  return hashSeed(octSeed);
}

// Total octave amplitude norm matching packages/noise/src/fractal.ts bit-for-bit.
export const LOCAL_OCTAVE_NORM = (() => {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    norm += amp;
    amp *= LOCAL_GAIN;
  }
  return norm;
})();

export function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function fillGradTables(buffer: ArrayBuffer): void {
  const gx = new Float64Array(buffer, 0, 256);
  const gy = new Float64Array(buffer, 2048, 256);
  const gradLen = Math.SQRT2;
  for (let i = 0; i < 256; i++) {
    const a = (i * 2 * Math.PI) / 256;
    gx[i] = dcos(a) * gradLen;
    gy[i] = dsin(a) * gradLen;
  }
}

export interface SharedKernelTables {
  readonly octH0Builder: Int32Array;
  readonly octH0Fbm: Int32Array;
  readonly octH0Ridged: Int32Array;
  readonly provCdf: Float64Array;
  readonly styleAmp: Float64Array;
  readonly styleRidge: Float64Array;
  readonly styleTerrace: Float64Array;
  lastRingKey: string | null;
}

export function populateRingTables(tables: SharedKernelTables, ctx: RingContext): boolean {
  if (resolveTerrainVersion(ctx) === 2) return false;
  const styleCount = ctx.provinceStyles.length;
  if (
    styleCount === 0 ||
    styleCount > MAX_PROVINCE_STYLES ||
    ctx.builderOctaves.octaves !== BUILDER_OCTAVE_COUNT ||
    ctx.builderOctaves.gain !== BUILDER_GAIN ||
    ctx.builderOctaves.firstPeriodY !== 0 ||
    ctx.localOctaves.octaves !== TERRAIN_OCTAVES ||
    ctx.localOctaves.gain !== LOCAL_GAIN ||
    ctx.localOctaves.firstPeriodY !== 0
  ) {
    return false;
  }
  if (tables.lastRingKey === ctx.ringKey) return true;
  // Clear before mutating shared linear-memory tables so a mid-loop abort never aliases the old key.
  tables.lastRingKey = null;

  for (let i = 0; i < BUILDER_OCTAVE_COUNT; i++) {
    tables.octH0Builder[i] = octaveStartH0(ctx.builderSeed, i);
  }
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    tables.octH0Fbm[i] = octaveStartH0(ctx.fbmSeed, i);
    tables.octH0Ridged[i] = octaveStartH0(ctx.ridgedSeed, i);
  }
  const styles = ctx.provinceStyles;
  const cdf = ctx.provinceCdf;
  for (let i = 0; i < styleCount; i++) {
    const s = styles[i];
    if (!s) return false;
    tables.provCdf[i] = cdf[i] as number;
    tables.styleAmp[i] = s.heightAmplitudeM;
    tables.styleRidge[i] = s.ridgeWeight;
    tables.styleTerrace[i] = s.terraceStepM;
  }
  tables.lastRingKey = ctx.ringKey;
  return true;
}
