// Lazy synchronous zero-import Fixed-Width v128 SIMD WAT/WASM runtime for
// `seedEcologyInitialPopulations` (#6124).
//
// `ecology-seed-kernel.wasm` is 2,486 B (<= 4,096 B) with 0 external WASM imports so
// `new WebAssembly.Module(bytes)` compiles synchronously on browser main threads, Web Workers,
// and Node, while yielding 0-ULP bit-exact parity with pure-TS seeding.
import { clamp, dpowBatch, lerp } from '@arcward/detmath';
import { deriveSeed } from '@arcward/rng';
import {
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceBatch,
} from '../../context/ring-context.ts';
import type { Species, TreeOfLife } from '../../life/tree-of-life/index.ts';
import { sanitizeSlug } from '../../life/tree-of-life/species.ts';
import { ECOLOGY_ROLE_ID, type EcologyFoodWeb } from '../food-web.ts';
import { ECOLOGY_SEED_KERNEL_WASM_B64 } from './bytes.ts';

const MAX_STYLES = 32;
const MAX_ELIGIBLE_PER_STYLE = 512;
const MAX_ELIGIBLE_TOTAL = 2048;
const MAX_CHUNK_CELLS = 2048;
const MAX_CHOSEN = 12;
const MAX_DPOW_SLOTS = MAX_CHUNK_CELLS * MAX_CHOSEN;
const MAX_STR_BYTES = 1024;
const IDLE_RELEASE_MS = 10_000;

const B64_LUT = (() => {
  const lut = new Uint8Array(128).fill(255);
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) lut[alpha.charCodeAt(i)] = i;
  return lut;
})();

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const outLen = ((len * 3) >> 2) - pad;
  const buf = new ArrayBuffer(outLen);
  const out = new Uint8Array(buf);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LUT[b64.charCodeAt(i)] ?? 0;
    const b = B64_LUT[b64.charCodeAt(i + 1)] ?? 0;
    const c = B64_LUT[b64.charCodeAt(i + 2)] ?? 0;
    const d = B64_LUT[b64.charCodeAt(i + 3)] ?? 0;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < outLen) out[p++] = (n >>> 16) & 0xff;
    if (p < outLen) out[p++] = (n >>> 8) & 0xff;
    if (p < outLen) out[p++] = n & 0xff;
  }
  return out;
}

interface EcologySeedKernelExports {
  mem: WebAssembly.Memory;
  elemKeyStr(ptr: number, len: number, outPtr: number): void;
  setStyleAsmBase(styleIdx: number, ptr: number, len: number): void;
  selectUniqueChunk(chunkCells: number): number;
  finishUniqueChunk(uniqCount: number): void;
}

interface EcologySeedRuntime {
  readonly exports: EcologySeedKernelExports;
  readonly u32: Uint32Array;
  readonly rankPow: Float64Array;
  readonly styleStart: Int32Array;
  readonly styleLen: Int32Array;
  readonly strScratch: Uint8Array;
  readonly eligKeyU32: Uint32Array;
  readonly eligBaseFit: Float64Array;
  readonly eligRole: Uint8Array;
  readonly eligEcoSlot: Int8Array;
  readonly cellToUniq: Int32Array;
  readonly chunkDom: Int32Array;
  readonly chunkCellS: Int32Array;
  readonly chunkCellU: Int32Array;
  readonly dpowInFits: Float64Array;
  readonly dpowOutPow: Float64Array;
  readonly compiledCount: Uint8Array;
  readonly compiledSlots: Uint8Array;
  readonly compiledWeights: Uint16Array;
  readonly fitExpArr: Float64Array;
  readonly rankArr: Float64Array;
  readonly rankExpArr: Float64Array;
  readonly rowUNorms: Float64Array;
  readonly sNorms: Float64Array;
  readonly uNorms: Float64Array;
  readonly ampScratch: Float64Array;
  readonly ridgeScratch: Float64Array;
}

const utf8 = new TextEncoder();
let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let cachedModule: WebAssembly.Module | null = null;
let runtime: EcologySeedRuntime | null = null;
let wasmUnavailable = false;
let forceFallback = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleRelease(): void {
  clearIdleTimer();
  if (typeof setTimeout !== 'function') return;
  const timer = setTimeout(() => {
    idleTimer = null;
    runtime = null;
  }, IDLE_RELEASE_MS);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  idleTimer = timer;
}

/** Releases the cached WASM seeding instance while keeping the compiled Module cached. */
export function disposeEcologySeedWasmInstance(): void {
  clearIdleTimer();
  runtime = null;
}

/** Returns compiled `ecology-seed-kernel.wasm` bytes (`2,486 B <= 4,096 B`). */
export function getEcologySeedWasmBytes(): Uint8Array<ArrayBuffer> {
  if (cachedBytes === null) cachedBytes = decodeBase64(ECOLOGY_SEED_KERNEL_WASM_B64);
  return cachedBytes;
}

/** Compiles and caches the synchronous WASM module, or `null` if unavailable. */
export function getEcologySeedWasmModule(): WebAssembly.Module | null {
  if (forceFallback || wasmUnavailable) return null;
  if (cachedModule !== null) return cachedModule;
  try {
    if (typeof WebAssembly !== 'object' || typeof WebAssembly.Module !== 'function') {
      wasmUnavailable = true;
      return null;
    }
    cachedModule = new WebAssembly.Module(getEcologySeedWasmBytes());
    return cachedModule;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

export function isEcologySeedWasmAvailable(): boolean {
  return getEcologySeedWasmModule() !== null;
}

export function setForceEcologySeedWasmFallback(disabled: boolean): void {
  forceFallback = disabled;
}

function getRuntime(): EcologySeedRuntime | null {
  if (forceFallback || wasmUnavailable) return null;
  if (runtime !== null) {
    scheduleIdleRelease();
    return runtime;
  }
  const mod = getEcologySeedWasmModule();
  if (!mod) return null;
  try {
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as EcologySeedKernelExports;
    const { buffer } = exports.mem;
    const rankArr = new Float64Array(MAX_CHOSEN);
    for (let i = 0; i < MAX_CHOSEN; i++) rankArr[i] = i + 1;
    runtime = {
      exports,
      u32: new Uint32Array(buffer),
      rankPow: new Float64Array(buffer, 32, MAX_CHOSEN),
      styleStart: new Int32Array(buffer, 384, MAX_STYLES),
      styleLen: new Int32Array(buffer, 512, MAX_STYLES),
      strScratch: new Uint8Array(buffer, 1024, MAX_STR_BYTES),
      eligKeyU32: new Uint32Array(buffer, 4096, MAX_ELIGIBLE_TOTAL * 2),
      eligBaseFit: new Float64Array(buffer, 20480, MAX_ELIGIBLE_TOTAL),
      eligRole: new Uint8Array(buffer, 36864, MAX_ELIGIBLE_TOTAL),
      eligEcoSlot: new Int8Array(buffer, 38912, MAX_ELIGIBLE_TOTAL),
      cellToUniq: new Int32Array(buffer, 40960, MAX_CHUNK_CELLS),
      chunkDom: new Int32Array(buffer, 49152, MAX_CHUNK_CELLS),
      chunkCellS: new Int32Array(buffer, 57344, MAX_CHUNK_CELLS),
      chunkCellU: new Int32Array(buffer, 65536, MAX_CHUNK_CELLS),
      dpowInFits: new Float64Array(buffer, 131072, MAX_DPOW_SLOTS),
      dpowOutPow: new Float64Array(buffer, 327680, MAX_DPOW_SLOTS),
      compiledCount: new Uint8Array(buffer, 548864, MAX_CHUNK_CELLS),
      compiledSlots: new Uint8Array(buffer, 552960, MAX_DPOW_SLOTS),
      compiledWeights: new Uint16Array(buffer, 577536, MAX_DPOW_SLOTS),
      fitExpArr: new Float64Array(MAX_DPOW_SLOTS),
      rankArr,
      rankExpArr: new Float64Array(MAX_CHOSEN),
      rowUNorms: new Float64Array(MAX_CHUNK_CELLS),
      sNorms: new Float64Array(MAX_CHUNK_CELLS),
      uNorms: new Float64Array(MAX_CHUNK_CELLS),
      ampScratch: new Float64Array(MAX_CHUNK_CELLS),
      ridgeScratch: new Float64Array(MAX_CHUNK_CELLS),
    };
    scheduleIdleRelease();
    return runtime;
  } catch {
    wasmUnavailable = true;
    return null;
  }
}

function writeUtf8(buf: Uint8Array, s: string): number {
  const n = s.length;
  if (n * 3 <= MAX_STR_BYTES) {
    for (let i = 0; i < n; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0x80) {
        const enc = utf8.encode(s);
        if (enc.length > MAX_STR_BYTES) return -1;
        buf.set(enc, 0);
        return enc.length;
      }
      buf[i] = c;
    }
    return n;
  }
  const enc = utf8.encode(s);
  if (enc.length > MAX_STR_BYTES) return -1;
  buf.set(enc, 0);
  return enc.length;
}

function writeSeed64(u32: Uint32Array, wordIdx: number, seed: bigint): void {
  u32[wordIdx] = Number(BigInt.asUintN(32, seed));
  u32[wordIdx + 1] = Number(BigInt.asUintN(32, seed >> 32n));
}

interface PreparedSpecies {
  readonly sp: Species;
  readonly keyLo: number;
  readonly keyHi: number;
  readonly roleId: number;
  readonly ecoSlot: number;
  readonly rugged: number;
  readonly roleBonus: number;
  readonly plantStyles: readonly string[] | null;
}

/**
 * Populates `current` across `cols × rows` using `ecology-seed-kernel.wasm` + batched `dpowBatch`,
 * preserving 0-ULP bit-exact parity with pure-TS `seedEcologyInitialPopulations`.
 * Returns `false` when bounds exceed kernel tables or WebAssembly is disabled/unavailable.
 */
export function seedEcologyInitialPopulationsWasm(
  ctx: RingContext,
  tree: TreeOfLife,
  foodWeb: EcologyFoodWeb,
  cols: number,
  rows: number,
  speciesCount: number,
  suitabilityQ16: Uint16Array,
  current: Uint16Array,
): boolean {
  const rt = getRuntime();
  if (
    !rt ||
    speciesCount <= 0 ||
    speciesCount > 32 ||
    rows > MAX_CHUNK_CELLS ||
    ctx.provinceStyles.length === 0 ||
    ctx.provinceStyles.length > MAX_STYLES ||
    typeof ctx.spec.seed !== 'bigint' ||
    typeof tree.biosphere?.seed !== 'bigint' ||
    tree.species.length === 0 ||
    tree.species.length > MAX_ELIGIBLE_PER_STYLE
  ) {
    return false;
  }

  // Sort species by sp.id ascending ONCE so every style subset is already tie-break ordered.
  const spList: PreparedSpecies[] = [];
  for (let i = 0; i < tree.species.length; i++) {
    const sp = tree.species[i];
    if (!sp || typeof sp.id !== 'string') return false;
    const len = writeUtf8(rt.strScratch, sp.id);
    if (len < 0) return false;
    rt.exports.elemKeyStr(1024, len, 1024);
    const keyLo = rt.u32[256] ?? 0;
    const keyHi = rt.u32[257] ?? 0;
    const roleId = ECOLOGY_ROLE_ID[sp.role];
    if (roleId === undefined || roleId < 0 || roleId > 7) return false;
    const ecoSlot = foodWeb.slotById.get(sp.id);
    const rawRug = sp.climateAffinity?.ruggedness;
    const rugged = typeof rawRug === 'number' && Number.isFinite(rawRug) ? rawRug : 0.5;
    const plantStyles =
      sp.plant && Array.isArray(sp.plant.provinceStyles) ? sp.plant.provinceStyles : null;
    spList.push({
      sp,
      keyLo,
      keyHi,
      roleId,
      ecoSlot: ecoSlot !== undefined && ecoSlot >= 0 && ecoSlot < speciesCount ? ecoSlot : -1,
      rugged,
      roleBonus: sp.role === 'producer' ? 0.18 : 0.08,
      plantStyles,
    });
  }
  spList.sort((a, b) => (a.sp.id < b.sp.id ? -1 : a.sp.id > b.sp.id ? 1 : 0));

  const specEcoSeed = deriveSeed(ctx.spec.seed, 'ecology:province');
  const bioAsmSeed = deriveSeed(tree.biosphere.seed, 'assemblage');
  writeSeed64(rt.u32, 0, specEcoSeed);
  writeSeed64(rt.u32, 2, bioAsmSeed);

  const skew = clamp(
    Number.isFinite(tree.biosphere.dominanceSkew) ? tree.biosphere.dominanceSkew : 0.34,
    0,
    1,
  );
  const fitExp = lerp(0.9, 6.0, skew);
  const rankExp = -lerp(0.22, 2.35, skew);
  if (!Number.isFinite(fitExp) || !Number.isFinite(rankExp)) return false;

  rt.rankExpArr.fill(rankExp);
  dpowBatch(rt.rankArr, rt.rankExpArr, rt.rankPow);
  for (let r = 0; r < MAX_CHOSEN; r++) {
    if (!Number.isFinite(rt.rankPow[r])) return false;
  }

  // Build style tables once per style (aligned to even cursor for 16-byte v128.load alignment).
  rt.styleLen.fill(0);
  let cursor = 0;
  for (let s = 0; s < ctx.provinceStyles.length; s++) {
    const entry = ctx.provinceStyles[s] as ProvinceStyleEntry | undefined;
    if (!entry || entry.index < 0 || entry.index >= MAX_STYLES) continue;
    const st = entry.data;
    if (typeof st.id !== 'string') return false;
    const stLen = writeUtf8(rt.strScratch, st.id);
    if (stLen < 0) return false;
    rt.exports.setStyleAsmBase(entry.index, 1024, stLen);

    const ridgeW = Number.isFinite(st.ridgeWeight) ? st.ridgeWeight : 0;
    const ampM = Number.isFinite(st.heightAmplitudeM) ? st.heightAmplitudeM : 0;
    const targetRugged = clamp(ridgeW * 0.7 + clamp(ampM / 800, 0, 1) * 0.3, 0, 1);
    const slug = sanitizeSlug(st.id);

    cursor = (cursor + 1) & ~1;
    const start = cursor;
    for (let i = 0; i < spList.length; i++) {
      const p = spList[i] as PreparedSpecies;
      if (
        p.plantStyles !== null &&
        !p.plantStyles.includes(st.id) &&
        !p.plantStyles.includes(slug)
      ) {
        continue;
      }
      if (cursor >= MAX_ELIGIBLE_TOTAL) return false;
      const styleMatch = p.sp.styleId === st.id ? 0.45 : p.sp.styleId === null ? 0.2 : 0.25;
      const ruggedFit = 1 - Math.abs(p.rugged - targetRugged);
      rt.eligKeyU32[cursor * 2] = p.keyLo;
      rt.eligKeyU32[cursor * 2 + 1] = p.keyHi;
      rt.eligBaseFit[cursor] = ruggedFit * 0.55 + styleMatch + p.roleBonus;
      rt.eligRole[cursor] = p.roleId;
      rt.eligEcoSlot[cursor] = p.ecoSlot;
      cursor++;
    }
    const eligCount = cursor - start;
    if (eligCount > MAX_ELIGIBLE_PER_STYLE) return false;
    rt.styleStart[entry.index] = start;
    rt.styleLen[entry.index] = eligCount;
  }

  for (let row = 0; row < rows; row++) {
    rt.rowUNorms[row] = ((row + 0.5) / rows) * 2 - 1;
  }
  const rowUView = rt.rowUNorms.subarray(0, rows);
  const maxCols = Math.max(1, Math.floor(MAX_CHUNK_CELLS / rows));
  const carryingScale = foodWeb.carryingScaleQ16;
  const cellToUniq = rt.cellToUniq;
  const compiledCount = rt.compiledCount;
  const compiledSlots = rt.compiledSlots;
  const compiledWeights = rt.compiledWeights;

  let primedFitExp = Number.NaN;
  for (let startCol = 0; startCol < cols; startCol += maxCols) {
    const colCount = Math.min(maxCols, cols - startCol);
    const chunkCells = colCount * rows;
    let p = 0;
    for (let lc = 0; lc < colCount; lc++) {
      const sNorm = (startCol + lc + 0.5) / cols;
      rt.sNorms.fill(sNorm, p, p + rows);
      rt.uNorms.set(rowUView, p);
      p += rows;
    }

    sampleProvinceBatch(
      ctx,
      rt.sNorms,
      rt.uNorms,
      chunkCells,
      rt.chunkDom,
      rt.chunkCellS,
      rt.chunkCellU,
      rt.ampScratch,
      rt.ridgeScratch,
    );

    const packed = rt.exports.selectUniqueChunk(chunkCells);
    const uniqCount = packed >>> 16;
    const totalFits = packed & 0xffff;
    if (totalFits > 0) {
      if (primedFitExp !== fitExp) {
        rt.fitExpArr.fill(fitExp);
        primedFitExp = fitExp;
      }
      dpowBatch(
        rt.dpowInFits.subarray(0, totalFits),
        rt.fitExpArr.subarray(0, totalFits),
        rt.dpowOutPow.subarray(0, totalFits),
      );
      rt.exports.finishUniqueChunk(uniqCount);
    }

    const cellOffset = startCol * rows;
    for (let k = 0; k < chunkCells; k++) {
      const u = cellToUniq[k] ?? -1;
      if (u < 0) continue;
      const cnt = compiledCount[u] ?? 0;
      const slotBase = u * MAX_CHOSEN;
      const cellBase = (cellOffset + k) * speciesCount;
      for (let m = 0; m < cnt; m++) {
        const slot = compiledSlots[slotBase + m] ?? 0;
        const suit = suitabilityQ16[cellBase + slot] ?? 0;
        if (suit === 0) continue;
        const cap = (Math.imul(suit, carryingScale[slot] ?? 0) >>> 0) >>> 16;
        const seeded = (Math.imul(cap, compiledWeights[slotBase + m] ?? 0) >>> 0) >>> 16;
        if (seeded > (current[cellBase + slot] ?? 0)) {
          current[cellBase + slot] = seeded;
        }
      }
    }
  }

  return true;
}
