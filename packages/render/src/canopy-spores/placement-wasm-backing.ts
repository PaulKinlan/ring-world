// Resident WASM spore cache backing and packing/fallback synchronization for CanopySporesScratch.
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  CANOPY_SPORES_INSTANCE_FLOATS,
  CANOPY_SPORES_MAX_WOODLAND_H_M,
  CANOPY_SPORES_MIN_WOODLAND_H_M,
  type CanopySporesHeightSampler,
  type CanopySporesScratch,
  CONCENTRIC_OFFSETS,
  wrapDeltaS,
} from './placement-types.ts';
import {
  CANOPY_SPORES_F64_STRIDE,
  CANOPY_SPORES_MAX_WASM_CELLS,
  type CanopySporesWasmKernel,
} from './wasm/index.ts';

interface SporeWasmBacking {
  flatSpores: Float64Array | null;
  hasSnapshot: boolean;
  residentKernel: CanopySporesWasmKernel | null;
  sporesDirty: boolean;
}

const sporeBackings = new WeakMap<CanopySporesScratch, SporeWasmBacking>();
let activeSporeOwner: CanopySporesScratch | null = null;
let activeSporeKernel: CanopySporesWasmKernel | null = null;

function getSporeBacking(scratch: CanopySporesScratch): SporeWasmBacking {
  let b = sporeBackings.get(scratch);
  if (b === undefined) {
    b = { flatSpores: null, hasSnapshot: false, residentKernel: null, sporesDirty: false };
    sporeBackings.set(scratch, b);
  }
  return b;
}

function snapshotSporeBacking(
  scratch: CanopySporesScratch,
  b: SporeWasmBacking,
  k: CanopySporesWasmKernel,
): void {
  if (b.hasSnapshot || scratch.sporeCount <= 0) {
    b.hasSnapshot = true;
    return;
  }
  const len = scratch.sporeCount * CANOPY_SPORES_F64_STRIDE;
  if (b.flatSpores === null || b.flatSpores.length < len) {
    b.flatSpores = new Float64Array(CANOPY_SPORES_MAX_WASM_CELLS * CANOPY_SPORES_F64_STRIDE);
  }
  b.flatSpores.set(k.sporesF64.subarray(0, len));
  b.hasSnapshot = true;
}

function syncSporesObjectsFromFlat(scratch: CanopySporesScratch, src: Float64Array): void {
  const count = scratch.sporeCount;
  for (let i = 0; i < count; i++) {
    const sp = scratch.spores[i];
    if (!sp) break;
    const off = i * CANOPY_SPORES_F64_STRIDE;
    sp.worldS = src[off + 0] as number;
    sp.worldU = src[off + 1] as number;
    sp.baseH = src[off + 2] as number;
    sp.radiusM = src[off + 3] as number;
    sp.driftAmpM = src[off + 4] as number;
    sp.phase = src[off + 5] as number;
    sp.driftHz = src[off + 6] as number;
    sp.speciesMix = src[off + 7] as number;
  }
}

function ensureSporeResidentInWasm(
  k: CanopySporesWasmKernel,
  scratch: CanopySporesScratch,
  b: SporeWasmBacking,
): boolean {
  if (scratch.sporeCount > CANOPY_SPORES_MAX_WASM_CELLS) return false;
  if (activeSporeOwner === scratch && activeSporeKernel === k) return true;
  if (activeSporeOwner !== null && activeSporeOwner !== scratch && activeSporeKernel === k) {
    snapshotSporeBacking(activeSporeOwner, getSporeBacking(activeSporeOwner), k);
  }
  const count = scratch.sporeCount;
  if (count > 0) {
    const len = count * CANOPY_SPORES_F64_STRIDE;
    if (b.hasSnapshot && b.flatSpores !== null) {
      k.sporesF64.set(b.flatSpores.subarray(0, len));
    } else if (b.residentKernel !== null) {
      snapshotSporeBacking(scratch, b, b.residentKernel);
      if (b.flatSpores !== null) {
        k.sporesF64.set(b.flatSpores.subarray(0, len));
      }
    } else if (!b.sporesDirty) {
      const dst = k.sporesF64;
      for (let i = 0; i < count; i++) {
        const sp = scratch.spores[i];
        if (!sp) break;
        const off = i * CANOPY_SPORES_F64_STRIDE;
        dst[off + 0] = sp.worldS;
        dst[off + 1] = sp.worldU;
        dst[off + 2] = sp.baseH;
        dst[off + 3] = sp.radiusM;
        dst[off + 4] = sp.driftAmpM;
        dst[off + 5] = sp.phase;
        dst[off + 6] = sp.driftHz;
        dst[off + 7] = sp.speciesMix;
      }
    } else {
      return false;
    }
  }
  b.residentKernel = k;
  activeSporeOwner = scratch;
  activeSporeKernel = k;
  return true;
}

export function populateSporesViaWasm(
  k: CanopySporesWasmKernel,
  scratch: CanopySporesScratch,
  mutableRing: RingSpec,
  sampler: CanopySporesHeightSampler,
  cellS: number,
  cellU: number,
  totalCellsS: number,
  halfW: number,
  circ: number,
  seedLow: number,
  selectChance: number,
  perCellMax: number,
  bands: number,
  cap: number,
): number {
  const b = getSporeBacking(scratch);
  if (activeSporeOwner !== null && activeSporeOwner !== scratch && activeSporeKernel === k) {
    snapshotSporeBacking(activeSporeOwner, getSporeBacking(activeSporeOwner), k);
  }
  if (!k.offsetsLoaded) {
    const off = k.offsetsI32;
    for (let i = 0; i < CONCENTRIC_OFFSETS.length; i++) {
      const cell = CONCENTRIC_OFFSETS[i];
      if (!cell) continue;
      off[i * 2] = cell.ds;
      off[i * 2 + 1] = cell.du;
    }
    k.offsetsLoaded = true;
  }
  const candCount = k.exports.prepCanopyCells(
    CONCENTRIC_OFFSETS.length,
    cellS,
    cellU,
    totalCellsS,
    halfW,
    circ,
    seedLow,
    selectChance,
    perCellMax,
    bands,
    TILE_BASE_M,
  );
  const { candU, candTs0, candSOff, candH, candMotes } = k;
  let probedCount = 0;
  let estSpores = 0;
  let probesAdded = 0;
  for (let idx = 0; idx < candCount && estSpores < cap; idx++) {
    const hC = sampler(
      mutableRing,
      candTs0[idx] as number,
      candSOff[idx] as number,
      candU[idx] as number,
    );
    probesAdded++;
    probedCount++;
    candH[idx] = hC;
    if (
      Number.isFinite(hC) &&
      hC >= CANOPY_SPORES_MIN_WOODLAND_H_M &&
      hC <= CANOPY_SPORES_MAX_WOODLAND_H_M
    ) {
      estSpores += candMotes[idx] as number;
    }
  }
  const count = k.exports.evalCanopySpores(
    probedCount,
    cap,
    seedLow,
    perCellMax,
    halfW,
    circ,
    bands,
  );
  scratch.sporeCount = count;
  b.hasSnapshot = false;
  b.residentKernel = k;
  b.sporesDirty = true;
  activeSporeOwner = scratch;
  activeSporeKernel = k;
  return probesAdded;
}

export function clearSporeWasmBacking(scratch: CanopySporesScratch): void {
  const b = sporeBackings.get(scratch);
  if (b !== undefined) {
    b.hasSnapshot = false;
    b.residentKernel = null;
    b.sporesDirty = false;
  }
  if (activeSporeOwner === scratch) {
    activeSporeOwner = null;
  }
}

export function packSporeInstancesViaWasmOrFallback(
  useWasm: boolean,
  k: CanopySporesWasmKernel | null,
  scratch: CanopySporesScratch,
  camS: number,
  viewU: number,
  circ: number,
): void {
  const inst = scratch.instances;
  const count = scratch.sporeCount;

  if (useWasm && k !== null) {
    const b = getSporeBacking(scratch);
    if (ensureSporeResidentInWasm(k, scratch, b)) {
      k.exports.packCanopySpores(count, camS, viewU, circ);
      inst.set(
        count < k.outSlices.length
          ? (k.outSlices[count] as Float32Array)
          : k.outF32.subarray(0, count * CANOPY_SPORES_F64_STRIDE),
      );
      return;
    }
  }

  const bFallback = sporeBackings.get(scratch);
  if (bFallback?.sporesDirty) {
    if (activeSporeOwner === scratch && activeSporeKernel !== null && !bFallback.hasSnapshot) {
      syncSporesObjectsFromFlat(scratch, activeSporeKernel.sporesF64);
    } else if (bFallback.hasSnapshot && bFallback.flatSpores !== null) {
      syncSporesObjectsFromFlat(scratch, bFallback.flatSpores);
    } else if (bFallback.residentKernel !== null) {
      snapshotSporeBacking(scratch, bFallback, bFallback.residentKernel);
      if (bFallback.flatSpores !== null) {
        syncSporesObjectsFromFlat(scratch, bFallback.flatSpores);
      }
    }
    bFallback.sporesDirty = false;
  }

  for (let i = 0; i < count; i++) {
    const s = scratch.spores[i];
    if (!s) continue;
    const base = i * CANOPY_SPORES_INSTANCE_FLOATS;
    inst[base + 0] = wrapDeltaS(camS, s.worldS, circ);
    inst[base + 1] = s.worldU - viewU;
    inst[base + 2] = s.baseH;
    inst[base + 3] = s.radiusM;
    inst[base + 4] = s.driftAmpM;
    inst[base + 5] = s.phase;
    inst[base + 6] = s.driftHz;
    inst[base + 7] = s.speciesMix;
  }
}
