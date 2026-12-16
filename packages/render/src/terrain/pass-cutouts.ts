// Active digging-pass horizontal cutout merging, partial selection, and uniform buffer upload.
import { deltaPosS, type FrameContext, type RenderPass, type RingPos } from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { deltaAlong } from '../frame/view.ts';
import { MAX_TERRAIN_DIG_CUTOUTS, type TerrainDigCutoutRect } from './pass-shared.ts';

const DIG_CUTOUT_HEADER_FLOATS = 12;
const DIG_CUTOUT_BOX_FLOATS = 8;
const DIG_CUTOUT_BUFFER_FLOATS =
  DIG_CUTOUT_HEADER_FLOATS + MAX_TERRAIN_DIG_CUTOUTS * DIG_CUTOUT_BOX_FLOATS;
const DIG_CUTOUT_BUFFER_BYTES = DIG_CUTOUT_BUFFER_FLOATS * 4;
const DIG_CUTOUT_OUTER_INSET_M = 0.55;
const DIG_CUTOUT_BOUNDS_INSET_M = 0.05;
const DIG_CUTOUT_SEAM_EPS_M = 0.05;

interface InternalDigCutout {
  readonly key: string;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly spanM: number;
}

interface DiggingCutoutBoxInput {
  ts0: number;
  s: number;
  u: number;
  h: number;
  spanM: number;
  hasBounds: boolean;
  minS: number;
  maxS: number;
  minU: number;
  maxU: number;
  minH: number;
  maxH: number;
}

interface DiggingCutoutProvider {
  collectActiveCutouts(ctx: FrameContext, out: DiggingCutoutBoxInput[]): number;
}

interface ActiveDigCutoutWork {
  ds: number;
  du: number;
  spanM: number;
  baseS0: number;
  baseS1: number;
  baseU0: number;
  baseU1: number;
  baseH0: number;
  baseH1: number;
  hasBounds: boolean;
  boundMinS: number;
  boundMaxS: number;
  boundMinU: number;
  boundMaxU: number;
  boundMinH: number;
  distSq: number;
}

export interface TerrainDigCutoutState {
  buffer: GPUBuffer | null;
  readonly bufData: ArrayBuffer;
  readonly f32: Float32Array;
  readonly u32: Uint32Array;
  readonly lastU32: Uint32Array;
  readonly rawList: InternalDigCutout[];
  readonly liveList: DiggingCutoutBoxInput[];
  readonly work: ActiveDigCutoutWork[];
  readonly posScratch: RingPos;
  activeCount: number;
  uploadedCount: number;
  hasUploaded: boolean;
}

/** Allocates long-lived CPU staging buffers for active digging cutout uniforms. */
export function createTerrainDigCutoutState(): TerrainDigCutoutState {
  const bufData = new ArrayBuffer(DIG_CUTOUT_BUFFER_BYTES);
  return {
    buffer: null,
    bufData,
    f32: new Float32Array(bufData),
    u32: new Uint32Array(bufData),
    lastU32: new Uint32Array(DIG_CUTOUT_BUFFER_FLOATS),
    rawList: [],
    liveList: [],
    work: [],
    posScratch: { ts0: 0, s: 0, u: 0, h: 0 },
    activeCount: 0,
    uploadedCount: 0,
    hasUploaded: false,
  };
}

/** Uploads initial empty digging cutout header once GPU buffer is created in `init()`. */
export function initTerrainDigCutoutBuffer(
  state: TerrainDigCutoutState,
  device: GPUDevice,
  usage: number,
): void {
  state.buffer = device.createBuffer({
    label: 'terrain dig cutouts',
    size: DIG_CUTOUT_BUFFER_BYTES,
    usage,
  });
  state.u32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
  state.lastU32.fill(0);
  state.activeCount = 0;
  state.uploadedCount = 0;
  state.hasUploaded = true;
  device.queue.writeBuffer(state.buffer, 0, state.bufData, 0, DIG_CUTOUT_HEADER_FLOATS * 4);
}

/** Releases GPU buffer and resets staged digging cutout state on pass teardown. */
export function destroyTerrainDigCutouts(state: TerrainDigCutoutState): void {
  state.buffer?.destroy();
  state.buffer = null;
  state.rawList.length = 0;
  state.work.length = 0;
  state.activeCount = 0;
  state.uploadedCount = 0;
  state.hasUploaded = false;
  state.lastU32.fill(0);
}

/** Sanitizes and stores horizontal digging chunk footprints from `setDigCutouts`. */
export function setTerrainDigCutouts(
  state: TerrainDigCutoutState,
  rects: readonly TerrainDigCutoutRect[],
): void {
  state.rawList.length = 0;
  if (!Array.isArray(rects) || rects.length === 0) return;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (!r || typeof r !== 'object') continue;
    const key = typeof r.key === 'string' ? r.key : '';
    const origin = r.origin;
    const spanM = r.spanM;
    if (
      !key ||
      !origin ||
      typeof origin !== 'object' ||
      !Number.isFinite(origin.ts0) ||
      !Number.isFinite(origin.s) ||
      !Number.isFinite(origin.u) ||
      !Number.isFinite(origin.h) ||
      !Number.isFinite(spanM) ||
      !(spanM > 0)
    ) {
      continue;
    }
    state.rawList.push({
      key,
      ts0: origin.ts0,
      s: origin.s,
      u: origin.u,
      h: origin.h,
      spanM,
    });
  }
}

function findDiggingCutoutProvider(
  passes: readonly RenderPass[] | undefined,
): DiggingCutoutProvider | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    if (
      p &&
      typeof p === 'object' &&
      typeof (p as Partial<DiggingCutoutProvider>).collectActiveCutouts === 'function'
    ) {
      return p as unknown as DiggingCutoutProvider;
    }
  }
  return null;
}

function clearUploadedDigCutouts(state: TerrainDigCutoutState, device: GPUDevice): void {
  state.activeCount = 0;
  const buf = state.buffer;
  if (buf && (state.uploadedCount > 0 || !state.hasUploaded)) {
    state.u32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
    state.lastU32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
    state.uploadedCount = 0;
    state.hasUploaded = true;
    device.queue.writeBuffer(buf, 0, state.bufData, 0, DIG_CUTOUT_HEADER_FLOATS * 4);
  }
}

/** Merges contiguous chunk columns, selects nearest cutouts, and uploads uniform buffer if changed. */
export function uploadTerrainDigCutouts(
  state: TerrainDigCutoutState,
  ctx: FrameContext,
  device: GPUDevice,
  cam: RingPos,
  circ: number,
): void {
  const buf = state.buffer;
  const rawList = state.rawList;
  if (rawList.length === 0) {
    clearUploadedDigCutouts(state, device);
    return;
  }

  const provider = findDiggingCutoutProvider((ctx as HifiFrameContext).passes);
  const liveList = state.liveList;
  const useLive = provider !== null;
  const sourceCount = useLive ? provider.collectActiveCutouts(ctx, liveList) : rawList.length;
  if (sourceCount === 0) {
    clearUploadedDigCutouts(state, device);
    return;
  }

  const work = state.work;
  let workCount = 0;
  for (let i = 0; i < sourceCount; i++) {
    let ts0: number;
    let s: number;
    let u: number;
    let h: number;
    let spanM: number;
    let hasBounds = false;
    let boundMinS = 0;
    let boundMaxS = 0;
    let boundMinU = 0;
    let boundMaxU = 0;
    let boundMinH = 0;
    if (useLive) {
      const item = liveList[i] as DiggingCutoutBoxInput;
      ts0 = item.ts0;
      s = item.s;
      u = item.u;
      h = item.h;
      spanM = item.spanM;
      hasBounds = item.hasBounds;
      if (hasBounds) {
        boundMinS = item.minS;
        boundMaxS = item.maxS;
        boundMinU = item.minU;
        boundMaxU = item.maxU;
        boundMinH = h + item.minH;
      }
    } else {
      const r = rawList[i] as InternalDigCutout;
      ts0 = r.ts0;
      s = r.s;
      u = r.u;
      h = r.h;
      spanM = r.spanM;
    }

    const posRef = state.posScratch;
    posRef.ts0 = ts0;
    posRef.s = s;
    posRef.u = u;
    posRef.h = h;
    let ds = deltaPosS(cam, posRef, circ);
    if (!Number.isFinite(ds)) {
      ds = deltaAlong(cam.ts0, cam.s, ts0, s, circ);
    }
    const du = u - cam.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(h)) continue;

    const halfShift = Math.min(0.5, spanM * 0.25);
    const baseS0 = ds - halfShift;
    const baseS1 = baseS0 + spanM;
    const baseU0 = du - halfShift;
    const baseU1 = baseU0 + spanM;
    const baseH0 = h - halfShift;
    const baseH1 = baseH0 + spanM;

    let mergedIdx = -1;
    for (let j = 0; j < workCount; j++) {
      const w = work[j] as ActiveDigCutoutWork;
      if (
        Math.abs(w.baseS0 - baseS0) < 1e-3 &&
        Math.abs(w.baseU0 - baseU0) < 1e-3 &&
        Math.abs(w.spanM - spanM) < 1e-3 &&
        Math.max(w.baseH0, baseH0) <= Math.min(w.baseH1, baseH1) + DIG_CUTOUT_SEAM_EPS_M
      ) {
        if (baseH0 < w.baseH0) w.baseH0 = baseH0;
        if (baseH1 > w.baseH1) w.baseH1 = baseH1;
        if (w.hasBounds && hasBounds) {
          if (boundMinS < w.boundMinS) w.boundMinS = boundMinS;
          if (boundMaxS > w.boundMaxS) w.boundMaxS = boundMaxS;
          if (boundMinU < w.boundMinU) w.boundMinU = boundMinU;
          if (boundMaxU > w.boundMaxU) w.boundMaxU = boundMaxU;
          if (boundMinH < w.boundMinH) w.boundMinH = boundMinH;
        } else {
          w.hasBounds = false;
        }
        const cs = 0.5 * (w.baseS0 + w.baseS1);
        const cu = 0.5 * (w.baseU0 + w.baseU1);
        const ch = 0.5 * (w.baseH0 + w.baseH1) - cam.h;
        w.distSq = cs * cs + cu * cu + ch * ch;
        mergedIdx = j;
        break;
      }
    }
    if (mergedIdx >= 0) {
      const w = work[mergedIdx] as ActiveDigCutoutWork;
      for (let k = workCount - 1; k >= 0; k--) {
        if (k === mergedIdx) continue;
        const other = work[k] as ActiveDigCutoutWork;
        if (
          Math.abs(other.baseS0 - w.baseS0) < 1e-3 &&
          Math.abs(other.baseU0 - w.baseU0) < 1e-3 &&
          Math.abs(other.spanM - w.spanM) < 1e-3 &&
          Math.max(w.baseH0, other.baseH0) <=
            Math.min(w.baseH1, other.baseH1) + DIG_CUTOUT_SEAM_EPS_M
        ) {
          if (other.baseH0 < w.baseH0) w.baseH0 = other.baseH0;
          if (other.baseH1 > w.baseH1) w.baseH1 = other.baseH1;
          if (w.hasBounds && other.hasBounds) {
            if (other.boundMinS < w.boundMinS) w.boundMinS = other.boundMinS;
            if (other.boundMaxS > w.boundMaxS) w.boundMaxS = other.boundMaxS;
            if (other.boundMinU < w.boundMinU) w.boundMinU = other.boundMinU;
            if (other.boundMaxU > w.boundMaxU) w.boundMaxU = other.boundMaxU;
            if (other.boundMinH < w.boundMinH) w.boundMinH = other.boundMinH;
          } else {
            w.hasBounds = false;
          }
          const cs = 0.5 * (w.baseS0 + w.baseS1);
          const cu = 0.5 * (w.baseU0 + w.baseU1);
          const ch = 0.5 * (w.baseH0 + w.baseH1) - cam.h;
          w.distSq = cs * cs + cu * cu + ch * ch;
          const last = work[workCount - 1] as ActiveDigCutoutWork;
          work[k] = last;
          work[workCount - 1] = other;
          if (mergedIdx === workCount - 1) mergedIdx = k;
          workCount -= 1;
        }
      }
      continue;
    }

    const cs = 0.5 * (baseS0 + baseS1);
    const cu = 0.5 * (baseU0 + baseU1);
    const ch = 0.5 * (baseH0 + baseH1) - cam.h;
    const distSq = cs * cs + cu * cu + ch * ch;
    let entry = work[workCount];
    if (!entry) {
      entry = {
        ds,
        du,
        spanM,
        baseS0,
        baseS1,
        baseU0,
        baseU1,
        baseH0,
        baseH1,
        hasBounds,
        boundMinS,
        boundMaxS,
        boundMinU,
        boundMaxU,
        boundMinH,
        distSq,
      };
      work[workCount] = entry;
    } else {
      entry.ds = ds;
      entry.du = du;
      entry.spanM = spanM;
      entry.baseS0 = baseS0;
      entry.baseS1 = baseS1;
      entry.baseU0 = baseU0;
      entry.baseU1 = baseU1;
      entry.baseH0 = baseH0;
      entry.baseH1 = baseH1;
      entry.hasBounds = hasBounds;
      entry.boundMinS = boundMinS;
      entry.boundMaxS = boundMaxS;
      entry.boundMinU = boundMinU;
      entry.boundMaxU = boundMaxU;
      entry.boundMinH = boundMinH;
      entry.distSq = distSq;
    }
    workCount++;
  }

  if (workCount > MAX_TERRAIN_DIG_CUTOUTS) {
    for (let i = 0; i < MAX_TERRAIN_DIG_CUTOUTS; i++) {
      let bestIdx = i;
      let bestDist = (work[i] as ActiveDigCutoutWork).distSq;
      for (let j = i + 1; j < workCount; j++) {
        const d = (work[j] as ActiveDigCutoutWork).distSq;
        if (d < bestDist) {
          bestDist = d;
          bestIdx = j;
        }
      }
      if (bestIdx !== i) {
        const tmp = work[i] as ActiveDigCutoutWork;
        work[i] = work[bestIdx] as ActiveDigCutoutWork;
        work[bestIdx] = tmp;
      }
    }
    workCount = MAX_TERRAIN_DIG_CUTOUTS;
  }

  if (workCount === 0) {
    clearUploadedDigCutouts(state, device);
    return;
  }

  const f32 = state.f32;
  const u32 = state.u32;
  let allSMin = Number.POSITIVE_INFINITY;
  let allUMin = Number.POSITIVE_INFINITY;
  let allSMax = Number.NEGATIVE_INFINITY;
  let allUMax = Number.NEGATIVE_INFINITY;
  let allHMin = Number.POSITIVE_INFINITY;
  let allHMax = Number.NEGATIVE_INFINITY;
  let outCount = 0;

  for (let i = 0; i < workCount; i++) {
    const wi = work[i] as ActiveDigCutoutWork;
    let adjNegS = false;
    let adjPosS = false;
    let adjNegU = false;
    let adjPosU = false;
    let adjNegH = false;
    let adjPosH = false;
    for (let j = 0; j < workCount; j++) {
      if (j === i) continue;
      const wj = work[j] as ActiveDigCutoutWork;
      const hCovers =
        wj.baseH0 <= wi.baseH0 + DIG_CUTOUT_SEAM_EPS_M &&
        wj.baseH1 >= wi.baseH1 - DIG_CUTOUT_SEAM_EPS_M;
      const uCovers =
        wj.baseU0 <= wi.baseU0 + DIG_CUTOUT_SEAM_EPS_M &&
        wj.baseU1 >= wi.baseU1 - DIG_CUTOUT_SEAM_EPS_M;
      const sCovers =
        wj.baseS0 <= wi.baseS0 + DIG_CUTOUT_SEAM_EPS_M &&
        wj.baseS1 >= wi.baseS1 - DIG_CUTOUT_SEAM_EPS_M;
      if (uCovers && hCovers) {
        if (Math.abs(wj.baseS1 - wi.baseS0) <= DIG_CUTOUT_SEAM_EPS_M) adjNegS = true;
        if (Math.abs(wj.baseS0 - wi.baseS1) <= DIG_CUTOUT_SEAM_EPS_M) adjPosS = true;
      }
      if (sCovers && hCovers) {
        if (Math.abs(wj.baseU1 - wi.baseU0) <= DIG_CUTOUT_SEAM_EPS_M) adjNegU = true;
        if (Math.abs(wj.baseU0 - wi.baseU1) <= DIG_CUTOUT_SEAM_EPS_M) adjPosU = true;
      }
      if (sCovers && uCovers) {
        if (Math.abs(wj.baseH1 - wi.baseH0) <= DIG_CUTOUT_SEAM_EPS_M) adjNegH = true;
        if (Math.abs(wj.baseH0 - wi.baseH1) <= DIG_CUTOUT_SEAM_EPS_M) adjPosH = true;
      }
    }
    const inset = Math.min(DIG_CUTOUT_OUTER_INSET_M, wi.spanM * 0.125);
    let sMin = wi.baseS0 + (adjNegS ? 0 : inset);
    let sMax = wi.baseS1 - (adjPosS ? 0 : inset);
    let uMin = wi.baseU0 + (adjNegU ? 0 : inset);
    let uMax = wi.baseU1 - (adjPosU ? 0 : inset);
    let hMin = wi.baseH0 + (adjNegH ? 0 : inset);
    const hMax = wi.baseH1 - (adjPosH ? 0 : inset);

    if (wi.hasBounds) {
      if (!adjNegS) sMin = Math.max(sMin, wi.ds + wi.boundMinS + DIG_CUTOUT_BOUNDS_INSET_M);
      if (!adjPosS) sMax = Math.min(sMax, wi.ds + wi.boundMaxS - DIG_CUTOUT_BOUNDS_INSET_M);
      if (!adjNegU) uMin = Math.max(uMin, wi.du + wi.boundMinU + DIG_CUTOUT_BOUNDS_INSET_M);
      if (!adjPosU) uMax = Math.min(uMax, wi.du + wi.boundMaxU - DIG_CUTOUT_BOUNDS_INSET_M);
      if (!adjNegH) hMin = Math.max(hMin, wi.boundMinH + DIG_CUTOUT_BOUNDS_INSET_M);
    }

    if (!(sMax > sMin && uMax > uMin && hMax > hMin)) {
      continue;
    }

    const o = DIG_CUTOUT_HEADER_FLOATS + outCount * DIG_CUTOUT_BOX_FLOATS;
    f32[o] = sMin;
    f32[o + 1] = uMin;
    f32[o + 2] = sMax;
    f32[o + 3] = uMax;
    f32[o + 4] = hMin;
    f32[o + 5] = hMax;
    f32[o + 6] = 0;
    f32[o + 7] = 0;
    outCount += 1;

    if (sMin < allSMin) allSMin = sMin;
    if (uMin < allUMin) allUMin = uMin;
    if (sMax > allSMax) allSMax = sMax;
    if (uMax > allUMax) allUMax = uMax;
    if (hMin < allHMin) allHMin = hMin;
    if (hMax > allHMax) allHMax = hMax;
  }

  if (outCount === 0) {
    clearUploadedDigCutouts(state, device);
    return;
  }

  u32[0] = outCount >>> 0;
  u32[1] = 0;
  u32[2] = 0;
  u32[3] = 0;
  f32[4] = allSMin;
  f32[5] = allUMin;
  f32[6] = allSMax;
  f32[7] = allUMax;
  f32[8] = allHMin;
  f32[9] = allHMax;
  f32[10] = 0;
  f32[11] = 0;
  state.activeCount = outCount;

  if (!buf) return;
  const wordCount = DIG_CUTOUT_HEADER_FLOATS + outCount * DIG_CUTOUT_BOX_FLOATS;
  const prev = state.lastU32;
  let changed = !state.hasUploaded || state.uploadedCount !== outCount;
  if (!changed) {
    for (let i = 0; i < wordCount; i++) {
      if (u32[i] !== prev[i]) {
        changed = true;
        break;
      }
    }
  }
  if (changed) {
    prev.set(u32.subarray(0, wordCount));
    state.uploadedCount = outCount;
    state.hasUploaded = true;
    device.queue.writeBuffer(buf, 0, state.bufData, 0, wordCount * 4);
  }
}
