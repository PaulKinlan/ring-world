// Zero-import, static 1-page WebAssembly runtime & TS-parity wrapper for Sea-Traffic placement (#736).
import type { RingSpec } from '@arcward/core';
import { windowBandPairCount } from '../../sky/oneill.ts';
import type { SeaTrafficGroundSampler, SeaTrafficPackScratch } from '../placement.ts';
import { SEA_TRAFFIC_KERNEL_WASM_B64 } from './bytes.ts';

const PAGE_BYTES = 65_536;
const MAX_CELLS = 256;
const MAX_VESSELS = 128;
const INSTANCE_FLOATS = 12;

// Offsets inside static 1-page (65,536 B) WASM linear memory (must match sea-traffic-kernel.wat).
const OFF_HULL_PALETTES = 0;
const OFF_SAIL_PALETTES = 128;
const OFF_CELL_CENTER_U = 2_304;
const OFF_CELL_CTS0 = 4_352;
const OFF_CELL_CS = 6_400;
const OFF_CELL_VESSEL_COUNT = 16_640;
const OFF_VESSEL_TMP = 17_408;
const OFF_OUT_INSTANCES = 18_432;

const HULL_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.26, 0.14, 0.09],
  [0.12, 0.22, 0.34],
  [0.42, 0.4, 0.36],
  [0.34, 0.15, 0.14],
];

const SAIL_PALETTES: readonly (readonly [number, number, number])[] = [
  [0.86, 0.82, 0.74],
  [0.92, 0.9, 0.86],
  [0.78, 0.46, 0.26],
  [0.82, 0.76, 0.58],
];

// Self-contained base64 decoder LUT (no `atob` / `Buffer` dependency in render worker/Node).
const B64_LUT = new Int16Array(128).fill(-1);
{
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alphabet.length; i++) {
    B64_LUT[alphabet.charCodeAt(i)] = i;
  }
}

export function decodeSeaTrafficWasmBase64(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const len = clean.length;
  if (len === 0 || (len & 3) !== 0) {
    throw new Error(`Invalid base64 WASM payload length: ${len}`);
  }
  let pad = 0;
  if (clean.charCodeAt(len - 1) === 61) pad++;
  if (clean.charCodeAt(len - 2) === 61) pad++;
  const outLen = (len >> 2) * 3 - pad;
  const out = new Uint8Array(outLen);
  let oi = 0;
  for (let i = 0; i < len; i += 4) {
    const c0 = B64_LUT[clean.charCodeAt(i)] ?? -1;
    const c1 = B64_LUT[clean.charCodeAt(i + 1)] ?? -1;
    const c2Raw = clean.charCodeAt(i + 2);
    const c3Raw = clean.charCodeAt(i + 3);
    const c2 = c2Raw === 61 ? 0 : (B64_LUT[c2Raw] ?? -1);
    const c3 = c3Raw === 61 ? 0 : (B64_LUT[c3Raw] ?? -1);
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      throw new Error(`Invalid base64 character at offset ${i}`);
    }
    const v = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[oi++] = (v >>> 16) & 0xff;
    if (c2Raw !== 61 && oi < outLen) out[oi++] = (v >>> 8) & 0xff;
    if (c3Raw !== 61 && oi < outLen) out[oi++] = v & 0xff;
  }
  return out;
}

interface SeaTrafficWasmExports {
  readonly mem: WebAssembly.Memory;
  readonly prepareCells: (
    camTs0: number,
    camS: number,
    camU: number,
    camCellSF: number,
    camCellUF: number,
    cellsAroundF: number,
    actualCellS: number,
    radiusS: number,
    radiusU: number,
    C: number,
    halfSafeW: number,
    seedU32: number,
    pairs: number,
    dNormCenter: number,
    maxCellDistSq: number,
    fwdS: number,
    fwdU: number,
    coneCos: number,
  ) => number;
  readonly beginVessel: (
    cellIdx: number,
    vIdx: number,
    seedU32: number,
    safeTime: number,
  ) => number;
  readonly evalVesselPos: (
    cellIdx: number,
    cosT: number,
    sinT: number,
    C: number,
    halfSafeW: number,
    pairs: number,
    dNormVessel: number,
  ) => number;
  readonly packVessel: (
    cellIdx: number,
    outIdx: number,
    camTs0: number,
    camS: number,
    camU: number,
    camH: number,
    C: number,
    fadeStart: number,
    maxDist: number,
    maxDistSq: number,
    seedU32: number,
  ) => number;
}

interface SeaTrafficWasmRuntime {
  readonly exports: SeaTrafficWasmExports;
  readonly cellCenterU: Float64Array;
  readonly cellCTs0: Float64Array;
  readonly cellCS: Float64Array;
  readonly cellVesselCount: Uint8Array;
  readonly vesselTmp: Float64Array;
  readonly outInstances: Float32Array;
}

let cachedBytes: Uint8Array | null = null;
let cachedModule: WebAssembly.Module | null = null;
let cachedRuntime: SeaTrafficWasmRuntime | null = null;
let compileFailed = false;
let disabledForTest = false;

export function getSeaTrafficWasmBytes(): Uint8Array {
  if (!cachedBytes) {
    cachedBytes = decodeSeaTrafficWasmBase64(SEA_TRAFFIC_KERNEL_WASM_B64);
  }
  return cachedBytes;
}

export function setSeaTrafficWasmDisabledForTest(disabled: boolean): void {
  disabledForTest = disabled;
}

export function resetSeaTrafficWasmForTest(): void {
  cachedBytes = null;
  cachedModule = null;
  cachedRuntime = null;
  compileFailed = false;
  disabledForTest = false;
}

export function getSeaTrafficWasmModule(): WebAssembly.Module | null {
  if (disabledForTest || compileFailed || typeof WebAssembly !== 'object') return null;
  if (cachedModule) return cachedModule;
  try {
    const raw = getSeaTrafficWasmBytes();
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    cachedModule = new WebAssembly.Module(copy);
    return cachedModule;
  } catch {
    compileFailed = true;
    return null;
  }
}

function getSeaTrafficWasmRuntime(): SeaTrafficWasmRuntime | null {
  if (disabledForTest || compileFailed || typeof WebAssembly !== 'object') return null;
  if (cachedRuntime) return cachedRuntime;
  const mod = getSeaTrafficWasmModule();
  if (!mod) return null;
  try {
    if (WebAssembly.Module.imports(mod).length !== 0) {
      compileFailed = true;
      return null;
    }
    const inst = new WebAssembly.Instance(mod, {});
    const ex = inst.exports as unknown as Partial<SeaTrafficWasmExports>;
    if (
      !(ex.mem instanceof WebAssembly.Memory) ||
      ex.mem.buffer.byteLength !== PAGE_BYTES ||
      typeof ex.prepareCells !== 'function' ||
      typeof ex.beginVessel !== 'function' ||
      typeof ex.evalVesselPos !== 'function' ||
      typeof ex.packVessel !== 'function'
    ) {
      compileFailed = true;
      return null;
    }
    const buf = ex.mem.buffer;
    const hullPal = new Float64Array(buf, OFF_HULL_PALETTES, 16);
    for (let i = 0; i < HULL_PALETTES.length; i++) {
      const p = HULL_PALETTES[i];
      if (!p) continue;
      hullPal[i * 4] = p[0];
      hullPal[i * 4 + 1] = p[1];
      hullPal[i * 4 + 2] = p[2];
      hullPal[i * 4 + 3] = 0;
    }
    const sailPal = new Float64Array(buf, OFF_SAIL_PALETTES, 16);
    for (let i = 0; i < SAIL_PALETTES.length; i++) {
      const p = SAIL_PALETTES[i];
      if (!p) continue;
      sailPal[i * 4] = p[0];
      sailPal[i * 4 + 1] = p[1];
      sailPal[i * 4 + 2] = p[2];
      sailPal[i * 4 + 3] = 0;
    }
    cachedRuntime = {
      exports: ex as SeaTrafficWasmExports,
      cellCenterU: new Float64Array(buf, OFF_CELL_CENTER_U, MAX_CELLS),
      cellCTs0: new Float64Array(buf, OFF_CELL_CTS0, MAX_CELLS),
      cellCS: new Float64Array(buf, OFF_CELL_CS, MAX_CELLS),
      cellVesselCount: new Uint8Array(buf, OFF_CELL_VESSEL_COUNT, MAX_CELLS),
      vesselTmp: new Float64Array(buf, OFF_VESSEL_TMP, 8),
      outInstances: new Float32Array(buf, OFF_OUT_INSTANCES, MAX_VESSELS * INSTANCE_FLOATS),
    };
    return cachedRuntime;
  } catch {
    compileFailed = true;
    return null;
  }
}

/**
 * Executes the WASM Sea-Traffic placement kernel or returns `null` to invoke the pure TS
 * fallback path cleanly.
 */
export function packSeaTrafficWasm(
  ring: RingSpec,
  camTs0: number,
  camS: number,
  camU: number,
  camH: number,
  C: number,
  cellsAround: number,
  actualCellS: number,
  camCellS: number,
  camCellU: number,
  radiusS: number,
  radiusU: number,
  halfSafeW: number,
  seedU32: number,
  safeTime: number,
  fadeStart: number,
  maxDist: number,
  maxDistSq: number,
  fwdS: number,
  fwdU: number,
  coneCos: number,
  maxVessels: number,
  scratch: SeaTrafficPackScratch,
  groundSampler: SeaTrafficGroundSampler,
): number | null {
  if (
    C <= 300 ||
    maxVessels > MAX_VESSELS ||
    cellsAround > 0x7fff_ffff ||
    Math.abs(camCellS) > 1e14 ||
    Math.abs(camCellU) > 1e14
  ) {
    return null;
  }
  if (maxVessels <= 0) return 0;

  const rt = getSeaTrafficWasmRuntime();
  if (!rt) return null;

  const pairs = ring.ends === 'caps' && (ring.bands ?? 1) >= 2 ? windowBandPairCount(ring) : 0;
  const dNormCenter = pairs > 0 ? 120 / C : 0;
  const dNormVessel = pairs > 0 ? 24 / C : 0;
  if (dNormCenter >= 0.9) return null;

  const maxCellDist = maxDist + 240;
  const activeCells = rt.exports.prepareCells(
    camTs0,
    camS,
    camU,
    camCellS,
    camCellU,
    cellsAround,
    actualCellS,
    radiusS,
    radiusU,
    C,
    halfSafeW,
    seedU32,
    pairs,
    dNormCenter,
    maxCellDist * maxCellDist,
    fwdS,
    fwdU,
    coneCos,
  );
  if (activeCells >= MAX_CELLS) return null;

  let count = 0;
  for (let i = 0; i < activeCells && count < maxVessels; i++) {
    const cTs0 = rt.cellCTs0[i] ?? 0;
    const cS = rt.cellCS[i] ?? 0;
    const centerU = rt.cellCenterU[i] ?? 0;

    const centerH = groundSampler(ring, cTs0, cS, centerU);
    if (!Number.isFinite(centerH) || centerH >= -1.2) continue;
    if (
      !(groundSampler(ring, cTs0, cS + 48, centerU) < -0.5) ||
      !(groundSampler(ring, cTs0, cS - 48, centerU) < -0.5) ||
      !(groundSampler(ring, cTs0, cS, centerU + 48) < -0.5) ||
      !(groundSampler(ring, cTs0, cS, centerU - 48) < -0.5)
    ) {
      continue;
    }

    const vCount = rt.cellVesselCount[i] ?? 1;
    for (let v = 0; v < vCount && count < maxVessels; v++) {
      const theta = rt.exports.beginVessel(i, v, seedU32, safeTime);
      const validPos = rt.exports.evalVesselPos(
        i,
        Math.cos(theta),
        Math.sin(theta),
        C,
        halfSafeW,
        pairs,
        dNormVessel,
      );
      if (!validPos) continue;

      const vTs0 = rt.vesselTmp[4] ?? 0;
      const vS = rt.vesselTmp[5] ?? 0;
      const vesselU = rt.vesselTmp[3] ?? 0;
      const vGroundH = groundSampler(ring, vTs0, vS, vesselU);
      if (!Number.isFinite(vGroundH) || vGroundH >= -1.2) continue;

      if (
        rt.exports.packVessel(
          i,
          count,
          camTs0,
          camS,
          camU,
          camH,
          C,
          fadeStart,
          maxDist,
          maxDistSq,
          seedU32,
        )
      ) {
        count++;
      }
    }
  }

  if (count > 0) {
    scratch.instances.set(rt.outInstances.subarray(0, count * INSTANCE_FLOATS));
  }
  return count;
}
