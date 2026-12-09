// Lazy synchronous WebAssembly runtimes for @arcward/worldgen tree-of-life (#1456).
//
// Three single-purpose modules (`lineage-kernel.wasm`, `species-kernel.wasm`, `assemblage-kernel.wasm`),
// each strictly <= 4,096 bytes with zero external imports, compile synchronously on browser main
// threads, Web Workers, and Node. When dynamic Wasm compilation is disabled (e.g. Cloudflare Workers)
// or inputs exceed static buffer bounds, callers fall back seamlessly to pure TypeScript.
import type {
  GroundcoverSpecies,
  PlantCrown,
  PlantLeaf,
  PlantSpecies,
  ProvinceStyleData,
  TreeSpecies,
} from '@arcward/content';
import type { Rgb, Seed } from '@arcward/core';
import { clamp, dcosBatch, dpowBatch, dsinBatch } from '@arcward/detmath';
import type { Biosphere } from '../biosphere.ts';
import type { FloraBodyPlan, Gait, Habitat, Lineage, SurfaceKind, Symmetry } from '../lineages.ts';
import { type EcologicalRole, type Species, sanitizeSlug } from '../species.ts';
import {
  ASSEMBLAGE_KERNEL_WASM_B64,
  LINEAGE_KERNEL_WASM_B64,
  SPECIES_KERNEL_WASM_B64,
} from './bytes.ts';

export const MAX_WASM_LINEAGES = 32;
export const MAX_WASM_STYLES = 64;
export const MAX_WASM_SPECIES_BATCH = 128;
export const MAX_WASM_ASSEMBLAGE = 512;

const MAX_STR_CACHE = 256;
const MAX_SCRATCH_STR_BYTES = 4096;

const KINGDOM_NAMES = ['flora', 'fauna', 'drifters'] as const;
const HABITAT_NAMES: readonly Habitat[] = ['sea', 'land', 'air', 'wall'];
const SURFACE_NAMES: readonly SurfaceKind[] = ['bark', 'scale', 'fur', 'chitin', 'glassy'];
const SYMMETRY_NAMES: readonly Symmetry[] = ['bilateral', 'radial', 'spiral'];
const GAIT_NAMES: readonly Gait[] = ['sessile', 'drift', 'walk', 'crawl', 'swim', 'wing'];
const CROWN_NAMES: readonly PlantCrown[] = ['round', 'cone', 'umbrella', 'column', 'weeping'];
const LEAF_NAMES: readonly PlantLeaf[] = ['card', 'needle', 'frond'];
const ROLE_NAMES: readonly EcologicalRole[] = [
  'producer',
  'grazer',
  'browser',
  'predator',
  'scavenger',
  'pollinator',
  'decomposer',
  'filter-feeder',
];

const EMPTY_SURVIVAL = {
  edible: false as const,
  dangerous: false as const,
  drops: [] as readonly string[],
};

// Precomputed 16-entry rooting materials lookup keyed by 4-bit mask (grass=1, sand=2, rock=4, snow=8).
const MATERIALS_BY_MASK: readonly (readonly string[])[] = Array.from({ length: 16 }, (_, mask) => {
  const mats: string[] = [];
  if (mask & 1) mats.push('grass');
  if (mask & 2) mats.push('sand');
  if (mask & 4) mats.push('rock');
  if (mask & 8) mats.push('snow');
  return mats.length > 0 ? mats : ['grass', 'rock'];
});

interface LineageExports {
  mem: WebAssembly.Memory;
  evalLineagesPass1(evalCount: number): void;
  evalLineagesPass2(evalCount: number): void;
}

interface SpeciesExports {
  mem: WebAssembly.Memory;
  evalSpeciesBatch(reqCount: number): void;
}

interface AssemblageExports {
  mem: WebAssembly.Memory;
  elemKeyStr(ptr: number, len: number, outPtr: number): void;
  deriveAssemblageSeed(seedHi: number, seedLo: number, stylePtr: number, styleLen: number): void;
  evalAssemblageFits(n: number): void;
}

interface MemViews {
  u8: Uint8Array;
  u32: Uint32Array;
  i32: Int32Array;
  f64: Float64Array;
}

interface RuntimeState {
  lin: LineageExports;
  linV: MemViews;
  sp: SpeciesExports;
  spV: MemViews;
  asm: AssemblageExports;
  asmV: MemViews;
  keyLinLo: number;
  keyLinHi: number;
  keySpLo: number;
  keySpHi: number;
  keyBaseLo: number;
  keyBaseHi: number;
  keyAsmLo: number;
  keyAsmHi: number;
  strKeys: Map<string, readonly [number, number]>;
  slugCache: Map<string, string>;
  dpowFits: Float64Array;
  dpowFitExp: Float64Array;
  dpowRanks: Float64Array;
  dpowRankExp: Float64Array;
  dpowOutA: Float64Array;
  dpowOutB: Float64Array;
}

const utf8 = new TextEncoder();
let wasmEnabled = true;
let state: RuntimeState | null | undefined;
let linMod: WebAssembly.Module | null = null;
let spMod: WebAssembly.Module | null = null;
let asmMod: WebAssembly.Module | null = null;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function makeViews(mem: WebAssembly.Memory): MemViews {
  const buf = mem.buffer;
  return {
    u8: new Uint8Array(buf),
    u32: new Uint32Array(buf),
    i32: new Int32Array(buf),
    f64: new Float64Array(buf),
  };
}

function writeUtf8(u8: Uint8Array, ptr: number, maxBytes: number, s: string): number {
  const n = s.length;
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x80) {
      const encoded = utf8.encode(s);
      if (encoded.length > maxBytes || ptr + encoded.length > u8.length) return -1;
      u8.set(encoded, ptr);
      return encoded.length;
    }
    if (i >= maxBytes || ptr + i >= u8.length) return -1;
    u8[ptr + i] = c;
  }
  return n;
}

function hashKeyUncached(rt: RuntimeState, s: string): readonly [number, number] | null {
  if (typeof s !== 'string') return null;
  let len: number;
  if (s.length * 3 <= MAX_SCRATCH_STR_BYTES) {
    len = writeUtf8(rt.asmV.u8, 0x0100, MAX_SCRATCH_STR_BYTES, s);
  } else {
    const encoded = utf8.encode(s);
    if (encoded.length > MAX_SCRATCH_STR_BYTES || 0x0100 + encoded.length > rt.asmV.u8.length) {
      return null;
    }
    rt.asmV.u8.set(encoded, 0x0100);
    len = encoded.length;
  }
  if (len < 0) return null;
  rt.asm.elemKeyStr(0x0100, len, 0x0018);
  return [rt.asmV.u32[6] ?? 0, rt.asmV.u32[7] ?? 0];
}

function elemKeyCached(rt: RuntimeState, s: string): readonly [number, number] | null {
  const hit = rt.strKeys.get(s);
  if (hit) return hit;
  const pair = hashKeyUncached(rt, s);
  if (!pair) return null;
  if (rt.strKeys.size >= MAX_STR_CACHE) rt.strKeys.clear();
  rt.strKeys.set(s, pair);
  return pair;
}

export function slugCached(rt: RuntimeState | null, raw: string): string {
  if (!rt) return sanitizeSlug(raw);
  const hit = rt.slugCache.get(raw);
  if (hit !== undefined) return hit;
  const slug = sanitizeSlug(raw);
  if (rt.slugCache.size >= MAX_STR_CACHE) rt.slugCache.clear();
  rt.slugCache.set(raw, slug);
  return slug;
}

export function getTreeOfLifeRuntime(): RuntimeState | null {
  if (!wasmEnabled) return null;
  if (state !== undefined) return state;
  if (typeof WebAssembly === 'undefined') {
    state = null;
    return null;
  }
  try {
    if (!linMod) linMod = new WebAssembly.Module(decodeBase64(LINEAGE_KERNEL_WASM_B64));
    if (!spMod) spMod = new WebAssembly.Module(decodeBase64(SPECIES_KERNEL_WASM_B64));
    if (!asmMod) asmMod = new WebAssembly.Module(decodeBase64(ASSEMBLAGE_KERNEL_WASM_B64));
    const lin = new WebAssembly.Instance(linMod).exports as unknown as LineageExports;
    const sp = new WebAssembly.Instance(spMod).exports as unknown as SpeciesExports;
    const asm = new WebAssembly.Instance(asmMod).exports as unknown as AssemblageExports;
    const linV = makeViews(lin.mem);
    const spV = makeViews(sp.mem);
    const asmV = makeViews(asm.mem);

    const rt: RuntimeState = {
      lin,
      linV,
      sp,
      spV,
      asm,
      asmV,
      keyLinLo: 0,
      keyLinHi: 0,
      keySpLo: 0,
      keySpHi: 0,
      keyBaseLo: 0,
      keyBaseHi: 0,
      keyAsmLo: 0,
      keyAsmHi: 0,
      strKeys: new Map(),
      slugCache: new Map(),
      dpowFits: new Float64Array(12),
      dpowFitExp: new Float64Array(12),
      dpowRanks: new Float64Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
      dpowRankExp: new Float64Array(12),
      dpowOutA: new Float64Array(12),
      dpowOutB: new Float64Array(12),
    };
    const kLin = hashKeyUncached(rt, 'lineage');
    const kSp = hashKeyUncached(rt, 'species');
    const kBase = hashKeyUncached(rt, 'base');
    const kAsm = hashKeyUncached(rt, 'assemblage');
    if (!kLin || !kSp || !kBase || !kAsm) {
      state = null;
      return null;
    }
    rt.keyLinLo = kLin[0];
    rt.keyLinHi = kLin[1];
    rt.keySpLo = kSp[0];
    rt.keySpHi = kSp[1];
    rt.keyBaseLo = kBase[0];
    rt.keyBaseHi = kBase[1];
    rt.keyAsmLo = kAsm[0];
    rt.keyAsmHi = kAsm[1];
    state = rt;
    return state;
  } catch {
    state = null;
    return null;
  }
}

/** Toggles synchronous Wasm kernels on or off for testing TS fallback parity. */
export function setTreeOfLifeWasmEnabled(enabled: boolean): void {
  wasmEnabled = enabled;
}

export function isTreeOfLifeWasmActive(): boolean {
  return getTreeOfLifeRuntime() !== null;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function u32ToSeed(lo: number, hi: number): Seed {
  return (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
}

function writeSeed(u32: Uint32Array, idx32: number, seed: Seed): void {
  u32[idx32] = Number(BigInt.asUintN(32, seed));
  u32[idx32 + 1] = Number(BigInt.asUintN(32, seed >> 32n));
}

function hasValidBiosphereHeader(bio: Biosphere): boolean {
  return (
    bio !== null &&
    typeof bio === 'object' &&
    typeof bio.seed === 'bigint' &&
    Array.isArray(bio.primaryLeafRgb) &&
    Array.isArray(bio.secondaryLeafRgb) &&
    Array.isArray(bio.barkBaseRgb) &&
    Array.isArray(bio.kingdoms)
  );
}

function canRunBiosphereInWasm(bio: Biosphere): boolean {
  if (
    !hasValidBiosphereHeader(bio) ||
    !Number.isInteger(bio.lineageCount) ||
    bio.lineageCount < 1 ||
    bio.lineageCount > MAX_WASM_LINEAGES ||
    !Number.isFinite(bio.strangeness) ||
    !Number.isFinite(bio.heightScale) ||
    !Number.isFinite(bio.aquaticFraction) ||
    !Number.isInteger(bio.treeDepth) ||
    bio.treeDepth < 0
  ) {
    return false;
  }
  const hasDrifters = bio.kingdoms.length === 3 && bio.kingdoms[2] === 'drifters';
  if (bio.kingdoms.length !== (hasDrifters ? 3 : 2)) return false;
  return bio.kingdoms[0] === 'flora' && bio.kingdoms[1] === 'fauna';
}

function writeBiosphereHeader(v: MemViews, rt: RuntimeState, bio: Biosphere): void {
  const f = v.f64;
  f[2] = bio.primaryLeafRgb[0];
  f[3] = bio.primaryLeafRgb[1];
  f[4] = bio.primaryLeafRgb[2];
  f[5] = bio.secondaryLeafRgb[0];
  f[6] = bio.secondaryLeafRgb[1];
  f[7] = bio.secondaryLeafRgb[2];
  f[8] = bio.barkBaseRgb[0];
  f[9] = bio.barkBaseRgb[1];
  f[10] = bio.barkBaseRgb[2];
  f[11] = finiteOr(bio.strangeness, 0.2);
  f[12] = finiteOr(bio.heightScale, 1);
  f[13] = finiteOr(bio.aquaticFraction, 0.35);
  f[14] = finiteOr(bio.diversityFactor, 0.7);

  v.i32[30] = bio.lineageCount;
  v.i32[31] = bio.treeDepth;
  v.i32[32] = bio.kingdoms.length === 3 ? 1 : 0;

  writeSeed(v.u32, 34, bio.seed);
  v.u32[38] = rt.keyLinLo;
  v.u32[39] = rt.keyLinHi;
  v.u32[40] = rt.keySpLo;
  v.u32[41] = rt.keySpHi;
}

function readLineageSlot(v: MemViews, i: number): Lineage {
  const b32 = (0x0400 + (i << 8)) >> 2;
  const b64 = (0x0400 + (i << 8)) >> 3;
  const u = v.u32;
  const i32 = v.i32;
  const f = v.f64;

  const parentRaw = i32[b32 + 3] ?? -1;
  const kingdom = KINGDOM_NAMES[i32[b32 + 5] ?? 0] ?? 'flora';
  const habitat = HABITAT_NAMES[i32[b32 + 6] ?? 1] ?? 'land';
  const surface = SURFACE_NAMES[i32[b32 + 7] ?? 0] ?? 'bark';
  const symmetry = SYMMETRY_NAMES[i32[b32 + 8] ?? 1] ?? 'radial';
  const limbCount = i32[b32 + 9] ?? 0;
  const gait = GAIT_NAMES[i32[b32 + 10] ?? 0] ?? 'sessile';
  const hasFlora = i32[b32 + 11] === 1;

  const base: Lineage = {
    id: `l${i}`,
    index: i,
    parentIndex: parentRaw >= 0 ? parentRaw : null,
    depth: i32[b32 + 4] ?? 0,
    seed: u32ToSeed(u[b32] ?? 0, u[b32 + 1] ?? 0),
    nameSeed: (u[b32 + 2] ?? 0) >>> 0,
    kingdom,
    habitat,
    surface,
    symmetry,
    baseColour: [f[b64 + 9] ?? 0, f[b64 + 10] ?? 0, f[b64 + 11] ?? 0],
    accentColour: [f[b64 + 12] ?? 0, f[b64 + 13] ?? 0, f[b64 + 14] ?? 0],
    sizeRangeM: [f[b64 + 15] ?? 1, f[b64 + 16] ?? 2],
    limbCount,
    gait,
  };
  if (!hasFlora) return base;

  const floraPlan: FloraBodyPlan = {
    crown: CROWN_NAMES[i32[b32 + 12] ?? 0] ?? 'round',
    leaf: LEAF_NAMES[i32[b32 + 13] ?? 0] ?? 'card',
    trunkTaper: f[b64 + 17] ?? 0.5,
    branchAngleDeg: [f[b64 + 18] ?? 20, f[b64 + 19] ?? 40],
    branchesPerNode: [i32[b32 + 14] ?? 2, i32[b32 + 15] ?? 3],
    lengthRatio: f[b64 + 20] ?? 0.7,
    levels: i32[b32 + 16] ?? 3,
    gravitropism: f[b64 + 21] ?? 0,
    leafSizeM: f[b64 + 22] ?? 1,
    leafDensity: f[b64 + 23] ?? 0.8,
    barkColour: [f[b64 + 24] ?? 0.2, f[b64 + 25] ?? 0.15, f[b64 + 26] ?? 0.1],
  };
  return { ...base, floraPlan };
}

/**
 * Evaluates lineages `0..evalCount-1` using `lineage-kernel.wasm` + batched `detmath` trig.
 * Leaves evaluated lineage binary records in `lineage-kernel.mem[0x0400..]` for direct copy
 * into `species-kernel.mem`.
 */
export function tryDeriveLineagesWasm(biosphere: Biosphere, evalCount: number): Lineage[] | null {
  const rt = getTreeOfLifeRuntime();
  if (!rt || !canRunBiosphereInWasm(biosphere)) return null;
  if (!Number.isInteger(evalCount) || evalCount < 1 || evalCount > biosphere.lineageCount) {
    return null;
  }

  try {
    writeBiosphereHeader(rt.linV, rt, biosphere);
    rt.lin.evalLineagesPass1(evalCount);

    const trigLen = evalCount * 2;
    const angBase = 0x2400 >> 3;
    const cosBase = 0x2600 >> 3;
    const sinBase = 0x2800 >> 3;
    const angSlice = rt.linV.f64.subarray(angBase, angBase + trigLen);
    const cosSlice = rt.linV.f64.subarray(cosBase, cosBase + trigLen);
    const sinSlice = rt.linV.f64.subarray(sinBase, sinBase + trigLen);
    dcosBatch(angSlice, cosSlice);
    dsinBatch(angSlice, sinSlice);

    rt.lin.evalLineagesPass2(evalCount);

    const out: Lineage[] = new Array(evalCount);
    for (let i = 0; i < evalCount; i++) {
      out[i] = readLineageSlot(rt.linV, i);
    }
    return out;
  } catch {
    return null;
  }
}

function writeLineageToSpeciesSlot(v: MemViews, slot: number, l: Lineage): boolean {
  if (!Number.isFinite(l.sizeRangeM[0]) || !Number.isFinite(l.sizeRangeM[1])) return false;
  const kIdx = l.kingdom === 'flora' ? 0 : l.kingdom === 'fauna' ? 1 : 2;
  const hIdx = l.habitat === 'sea' ? 0 : l.habitat === 'land' ? 1 : l.habitat === 'air' ? 2 : 3;
  const b32 = (0x0400 + (slot << 8)) >> 2;
  const b64 = (0x0400 + (slot << 8)) >> 3;
  writeSeed(v.u32, b32, l.seed);
  v.i32[b32 + 5] = kIdx;
  v.i32[b32 + 6] = hIdx;
  v.f64[b64 + 9] = l.baseColour[0];
  v.f64[b64 + 10] = l.baseColour[1];
  v.f64[b64 + 11] = l.baseColour[2];
  v.f64[b64 + 12] = l.accentColour[0];
  v.f64[b64 + 13] = l.accentColour[1];
  v.f64[b64 + 14] = l.accentColour[2];
  v.f64[b64 + 15] = l.sizeRangeM[0];
  v.f64[b64 + 16] = l.sizeRangeM[1];
  const fp = l.floraPlan;
  v.i32[b32 + 11] = fp ? 1 : 0;
  if (fp) {
    v.i32[b32 + 14] = fp.branchesPerNode[0];
    v.i32[b32 + 15] = fp.branchesPerNode[1];
    v.i32[b32 + 16] = fp.levels;
    v.f64[b64 + 17] = fp.trunkTaper;
    v.f64[b64 + 18] = fp.branchAngleDeg[0];
    v.f64[b64 + 19] = fp.branchAngleDeg[1];
    v.f64[b64 + 20] = fp.lengthRatio;
    v.f64[b64 + 21] = fp.gravitropism;
    v.f64[b64 + 22] = fp.leafSizeM;
    v.f64[b64 + 23] = fp.leafDensity;
    v.f64[b64 + 24] = fp.barkColour[0];
    v.f64[b64 + 25] = fp.barkColour[1];
    v.f64[b64 + 26] = fp.barkColour[2];
  }
  return true;
}

function writeStyleSlot(
  v: MemViews,
  rt: RuntimeState,
  slot: number,
  style: ProvinceStyleData | undefined,
): boolean {
  const b32 = (0x3000 + (slot << 6)) >> 2;
  const b64 = (0x3000 + (slot << 6)) >> 3;
  if (!style) {
    v.u32[b32] = rt.keyBaseLo;
    v.u32[b32 + 1] = rt.keyBaseHi;
    v.i32[b32 + 2] = 0;
    v.f64[b64 + 2] = 0;
    v.f64[b64 + 3] = 320;
    v.f64[b64 + 4] = 0;
    v.f64[b64 + 5] = 0;
    v.f64[b64 + 6] = 0;
    return true;
  }
  const keyPair = elemKeyCached(rt, style.id);
  if (!keyPair) return false;
  v.u32[b32] = keyPair[0];
  v.u32[b32 + 1] = keyPair[1];
  v.i32[b32 + 2] = 1;
  const rw = finiteOr(style.ridgeWeight, 0);
  const ampRaw = finiteOr(style.heightAmplitudeM, 0);
  v.f64[b64 + 2] = clamp(rw * 0.7 + clamp(ampRaw / 800, 0, 1) * 0.3, 0, 1);
  v.f64[b64 + 3] = clamp(finiteOr(style.heightAmplitudeM ?? 320, 320), 40, 1200);
  const offset =
    style.paletteOffsets?.grass ?? style.paletteOffsets?.sand ?? style.paletteOffsets?.rock;
  if (!offset) {
    v.f64[b64 + 4] = 0;
    v.f64[b64 + 5] = 0;
    v.f64[b64 + 6] = 0;
  } else {
    v.f64[b64 + 4] = clamp(finiteOr(offset[0], 0), -0.25, 0.25);
    v.f64[b64 + 5] = clamp(finiteOr(offset[1], 0), -0.25, 0.25);
    v.f64[b64 + 6] = clamp(finiteOr(offset[2], 0), -0.25, 0.25);
  }
  return true;
}

function readSpeciesOutput(
  v: MemViews,
  rt: RuntimeState,
  outIdx: number,
  lineage: Lineage,
  variantIndex: number,
  style: ProvinceStyleData | undefined,
  defaultStyleIds: readonly string[],
): Species {
  const b32 = (0x4800 + (outIdx << 9)) >> 2;
  const b64 = (0x4800 + (outIdx << 9)) >> 3;
  const u = v.u32;
  const i32 = v.i32;
  const f = v.f64;

  const seed = u32ToSeed(u[b32] ?? 0, u[b32 + 1] ?? 0);
  const nameSeed = (u[b32 + 2] ?? 0) >>> 0;
  const role = ROLE_NAMES[i32[b32 + 3] ?? 0] ?? 'producer';
  const hasPlant = i32[b32 + 4] === 1;

  const styleSlug = style ? slugCached(rt, style.id) : null;
  const id = styleSlug
    ? `${lineage.id}-v${variantIndex}-${styleSlug}`
    : `${lineage.id}-v${variantIndex}`;
  const baseColour: Rgb = [f[b64 + 8] ?? 0, f[b64 + 9] ?? 0, f[b64 + 10] ?? 0];
  const accentColour: Rgb = [f[b64 + 11] ?? 0, f[b64 + 12] ?? 0, f[b64 + 13] ?? 0];
  const sizeRangeM: [number, number] = [f[b64 + 14] ?? 0.1, f[b64 + 15] ?? 1];

  let plant: PlantSpecies | undefined;
  if (hasPlant) {
    const isTree = i32[b32 + 5] === 1;
    const matMask = i32[b32 + 6] ?? 5;
    const matsFallback = MATERIALS_BY_MASK[5] ?? ['grass', 'rock'];
    const materials = (MATERIALS_BY_MASK[matMask & 15] ?? matsFallback).slice();
    const styleIds = styleSlug ? [styleSlug] : defaultStyleIds.slice();
    const barkColour: Rgb = [f[b64 + 21] ?? 0.2, f[b64 + 22] ?? 0.15, f[b64 + 23] ?? 0.1];
    const leafA: Rgb = [f[b64 + 24] ?? 0.2, f[b64 + 25] ?? 0.5, f[b64 + 26] ?? 0.15];
    const leafB: Rgb = [f[b64 + 27] ?? 0.3, f[b64 + 28] ?? 0.6, f[b64 + 29] ?? 0.2];
    const slopeMaxDeg = i32[b32 + 7] ?? 30;
    const altitudeM: [number, number] = [i32[b32 + 8] ?? 1, i32[b32 + 9] ?? 320];
    const waterAffinity = f[b64 + 19] ?? 0;
    const densityPerHa = i32[b32 + 10] ?? 20;
    const clumping = f[b64 + 20] ?? 0.5;

    if (!isTree || !lineage.floraPlan) {
      const gc: GroundcoverSpecies = {
        id,
        kind: 'groundcover',
        provinceStyles: styleIds,
        materials,
        slopeMaxDeg,
        altitudeM,
        waterAffinity,
        densityPerHa,
        clumping,
        heightM: sizeRangeM,
        barkColour,
        leafColours: [leafA, leafB],
      };
      plant = gc;
    } else {
      const fp = lineage.floraPlan;
      const tr: TreeSpecies = {
        id,
        kind: 'tree',
        provinceStyles: styleIds,
        materials,
        slopeMaxDeg,
        altitudeM,
        waterAffinity,
        densityPerHa,
        clumping,
        heightM: sizeRangeM,
        barkColour,
        leafColours: [leafA, leafB],
        shape: {
          trunkTaper: f[b64 + 30] ?? fp.trunkTaper,
          branchAngleDeg: [f[b64 + 31] ?? 20, f[b64 + 32] ?? 40],
          branchesPerNode: [i32[b32 + 11] ?? 2, i32[b32 + 12] ?? 3],
          lengthRatio: f[b64 + 33] ?? fp.lengthRatio,
          levels: i32[b32 + 13] ?? 3,
          gravitropism: f[b64 + 34] ?? fp.gravitropism,
          crown: fp.crown,
          leaf: fp.leaf,
          leafSizeM: f[b64 + 35] ?? fp.leafSizeM,
          leafDensity: f[b64 + 36] ?? fp.leafDensity,
        },
      };
      plant = tr;
    }
  }

  const sp: Species = {
    id,
    lineageIndex: lineage.index,
    variantIndex,
    styleId: style ? style.id : null,
    seed,
    nameSeed,
    kingdom: lineage.kingdom,
    habitat: lineage.habitat,
    role,
    surface: lineage.surface,
    symmetry: lineage.symmetry,
    baseColour,
    accentColour,
    sizeRangeM,
    climateAffinity: {
      temperature: f[b64 + 16] ?? 0.5,
      moisture: f[b64 + 17] ?? 0.5,
      ruggedness: f[b64 + 18] ?? 0.3,
    },
    survival: EMPTY_SURVIVAL,
  };
  return plant ? { ...sp, plant } : sp;
}

export interface BatchSpeciesRequest {
  lineageSlot: number;
  lineage: Lineage;
  variantIndex: number;
  styleSlot: number;
  style: ProvinceStyleData | undefined;
}

/**
 * Evaluates a batch of species inside `species-kernel.wasm`. When `lineagesAlreadyInWasmMem`
 * is true (from `tryDeriveLineagesWasm`), copies the lineage binary records via `Uint8Array.set`.
 */
export function tryDeriveSpeciesBatchWasm(
  biosphere: Biosphere,
  lineages: readonly Lineage[],
  styles: readonly ProvinceStyleData[],
  requests: readonly BatchSpeciesRequest[],
  defaultStyleIds: readonly string[],
  lineagesAlreadyInWasmMem: boolean,
): Species[] | null {
  const rt = getTreeOfLifeRuntime();
  if (
    !rt ||
    !hasValidBiosphereHeader(biosphere) ||
    lineages.length > MAX_WASM_LINEAGES ||
    styles.length + 1 > MAX_WASM_STYLES
  ) {
    return null;
  }

  try {
    writeBiosphereHeader(rt.spV, rt, biosphere);
    if (lineagesAlreadyInWasmMem) {
      const byteEnd = 0x0400 + (lineages.length << 8);
      rt.spV.u8.set(rt.linV.u8.subarray(0x0400, byteEnd), 0x0400);
    } else {
      for (let i = 0; i < lineages.length; i++) {
        const lin = lineages[i];
        if (!lin || !writeLineageToSpeciesSlot(rt.spV, i, lin)) return null;
      }
    }

    if (!writeStyleSlot(rt.spV, rt, 0, undefined)) return null;
    for (let s = 0; s < styles.length; s++) {
      if (!writeStyleSlot(rt.spV, rt, s + 1, styles[s])) return null;
    }

    const out: Species[] = new Array(requests.length);
    for (let offset = 0; offset < requests.length; offset += MAX_WASM_SPECIES_BATCH) {
      const n = Math.min(MAX_WASM_SPECIES_BATCH, requests.length - offset);
      for (let j = 0; j < n; j++) {
        const req = requests[offset + j];
        if (
          !req?.lineage ||
          !Number.isInteger(req.lineageSlot) ||
          req.lineageSlot < 0 ||
          req.lineageSlot >= lineages.length ||
          !Number.isInteger(req.styleSlot) ||
          req.styleSlot < 0 ||
          req.styleSlot > styles.length ||
          !Number.isInteger(req.variantIndex) ||
          req.variantIndex < 0 ||
          req.variantIndex > 0x7fff_ffff
        ) {
          return null;
        }
        const q32 = (0x4000 + (j << 4)) >> 2;
        rt.spV.i32[q32] = req.lineageSlot;
        rt.spV.i32[q32 + 1] = req.variantIndex;
        rt.spV.i32[q32 + 2] = req.styleSlot;
        rt.spV.i32[q32 + 3] = req.lineage.index;
      }
      rt.sp.evalSpeciesBatch(n);
      for (let j = 0; j < n; j++) {
        const req = requests[offset + j];
        if (!req) return null;
        out[offset + j] = readSpeciesOutput(
          rt.spV,
          rt,
          j,
          req.lineage,
          req.variantIndex,
          req.style,
          defaultStyleIds,
        );
      }
    }
    return out;
  } catch {
    return null;
  }
}

/** Single-species WASM evaluation helper for standalone `deriveSpecies` calls. */
export function tryDeriveSingleSpeciesWasm(
  biosphere: Biosphere,
  lineage: Lineage,
  variantIndex: number,
  style: ProvinceStyleData | undefined,
  defaultStyleIds: readonly string[],
): Species | null {
  const rt = getTreeOfLifeRuntime();
  if (
    !rt ||
    !hasValidBiosphereHeader(biosphere) ||
    !lineage ||
    !Number.isInteger(variantIndex) ||
    variantIndex < 0 ||
    variantIndex > 0x7fff_ffff
  ) {
    return null;
  }
  try {
    writeBiosphereHeader(rt.spV, rt, biosphere);
    if (!writeLineageToSpeciesSlot(rt.spV, 0, lineage)) return null;
    if (!writeStyleSlot(rt.spV, rt, 0, style)) return null;
    const q32 = 0x4000 >> 2;
    rt.spV.i32[q32] = 0;
    rt.spV.i32[q32 + 1] = variantIndex;
    rt.spV.i32[q32 + 2] = 0;
    rt.spV.i32[q32 + 3] = lineage.index;
    rt.sp.evalSpeciesBatch(1);
    return readSpeciesOutput(rt.spV, rt, 0, lineage, variantIndex, style, defaultStyleIds);
  } catch {
    return null;
  }
}

export interface AssemblageScoreResult {
  readonly seed: Seed;
  readonly fits: Float64Array;
}

/**
 * Derives the province assemblage seed + deterministic species fit scores using
 * `assemblage-kernel.wasm`, avoiding JS `BigInt` & `TextEncoder` per species.
 */
export function tryScoreAssemblageWasm(
  bioSeed: Seed,
  styleId: string,
  seedHi: number,
  seedLo: number,
  eligible: readonly Species[],
  targetRugged: number,
): AssemblageScoreResult | null {
  const rt = getTreeOfLifeRuntime();
  if (
    !rt ||
    typeof bioSeed !== 'bigint' ||
    typeof styleId !== 'string' ||
    !Number.isFinite(targetRugged) ||
    !Array.isArray(eligible) ||
    eligible.length > MAX_WASM_ASSEMBLAGE
  ) {
    return null;
  }

  try {
    writeSeed(rt.asmV.u32, 2, bioSeed); // 0x0008
    rt.asmV.u32[4] = rt.keyAsmLo; // 0x0010
    rt.asmV.u32[5] = rt.keyAsmHi;

    let styleLen: number;
    if (styleId.length * 3 <= MAX_SCRATCH_STR_BYTES) {
      styleLen = writeUtf8(rt.asmV.u8, 0x0100, MAX_SCRATCH_STR_BYTES, styleId);
    } else {
      const encoded = utf8.encode(styleId);
      if (encoded.length > MAX_SCRATCH_STR_BYTES || 0x0100 + encoded.length > rt.asmV.u8.length) {
        return null;
      }
      rt.asmV.u8.set(encoded, 0x0100);
      styleLen = encoded.length;
    }
    if (styleLen < 0) return null;
    rt.asm.deriveAssemblageSeed(seedHi >>> 0, seedLo >>> 0, 0x0100, styleLen);
    const seed = u32ToSeed(rt.asmV.u32[0] ?? 0, rt.asmV.u32[1] ?? 0);

    const keyLoArr = rt.asmV.u32;
    const keyHiArr = rt.asmV.u32;
    const baseFitArr = rt.asmV.f64;
    const baseKeyLoIdx = 0x2000 >> 2;
    const baseKeyHiIdx = 0x2800 >> 2;
    const baseFitIdx = 0x3000 >> 3;

    for (let i = 0; i < eligible.length; i++) {
      const sp = eligible[i];
      if (!sp || typeof sp.id !== 'string' || !sp.climateAffinity) return null;
      const keyPair = elemKeyCached(rt, sp.id);
      if (!keyPair) return null;
      keyLoArr[baseKeyLoIdx + i] = keyPair[0];
      keyHiArr[baseKeyHiIdx + i] = keyPair[1];
      const ruggedFit = 1 - Math.abs(sp.climateAffinity.ruggedness - targetRugged);
      const styleMatch = sp.styleId === styleId ? 0.45 : sp.styleId === null ? 0.2 : 0.25;
      const roleBonus = sp.role === 'producer' ? 0.18 : 0.08;
      baseFitArr[baseFitIdx + i] = ruggedFit * 0.55 + styleMatch + roleBonus;
    }

    rt.asm.evalAssemblageFits(eligible.length);
    const outIdx = 0x4000 >> 3;
    return {
      seed,
      fits: rt.asmV.f64.subarray(outIdx, outIdx + eligible.length),
    };
  } catch {
    return null;
  }
}

/** Computes `dpow(fit, fitExp) * dpow(rank + 1, rankExp)` via batched `@arcward/detmath`. */
export function computeAssemblageAbundances(
  chosenFits: readonly number[],
  fitExp: number,
  rankExp: number,
): number[] {
  const n = chosenFits.length;
  const rt = getTreeOfLifeRuntime();
  if (!rt || n > 12) return [];

  const fits = rt.dpowFits.subarray(0, n);
  const fExps = rt.dpowFitExp.subarray(0, n);
  const ranks = rt.dpowRanks.subarray(0, n);
  const rExps = rt.dpowRankExp.subarray(0, n);
  const outA = rt.dpowOutA.subarray(0, n);
  const outB = rt.dpowOutB.subarray(0, n);
  for (let i = 0; i < n; i++) {
    fits[i] = chosenFits[i] ?? 0;
    fExps[i] = fitExp;
    rExps[i] = rankExp;
  }
  dpowBatch(fits, fExps, outA);
  dpowBatch(ranks, rExps, outB);

  const rawWeights = new Array<number>(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const w = (outA[i] ?? 0) * (outB[i] ?? 0);
    rawWeights[i] = w;
    total += w;
  }
  const fallback = 1 / n;
  const hasValidTotal = Number.isFinite(total) && total > 0;
  for (let i = 0; i < n; i++) {
    rawWeights[i] = hasValidTotal ? (rawWeights[i] ?? fallback) / total : fallback;
  }
  return rawWeights;
}
