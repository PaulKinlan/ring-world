// Allocation-free dry material feathering, BFS coastal dilation, and sRGB RGBA8 packing.
import { TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { fastLinearToSrgbByte, IS_LITTLE_ENDIAN } from './cache-shared.ts';

const COAST_DILATION_RADIUS = 5;
const DRY_BLEND_PASSES = 4;
const TEXEL_COUNT = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
const _workR = new Float32Array(TEXEL_COUNT);
const _workG = new Float32Array(TEXEL_COUNT);
const _workB = new Float32Array(TEXEL_COUNT);
const _workA = new Float32Array(TEXEL_COUNT);
const _dryR = new Float32Array(TEXEL_COUNT);
const _dryG = new Float32Array(TEXEL_COUNT);
const _dryB = new Float32Array(TEXEL_COUNT);
const _dryA = new Float32Array(TEXEL_COUNT);
const _filled = new Uint8Array(TEXEL_COUNT);
const _frontierA = new Uint16Array(TEXEL_COUNT);
const _frontierB = new Uint16Array(TEXEL_COUNT);
const _newlyFilled = new Uint16Array(TEXEL_COUNT);
const _queuedStamp = new Uint32Array(TEXEL_COUNT);
let _dilationStamp = 0;

function nextDilationStamp(): number {
  _dilationStamp = (_dilationStamp + 1) >>> 0;
  if (_dilationStamp === 0) {
    _queuedStamp.fill(0);
    _dilationStamp = 1;
  }
  return _dilationStamp;
}

// Fast allocation-free separable [1, 2, 1] dry-material feathering (strictly excluding water
// texels and restricting boundary texels to shared edges so adjacent tiles agree bit-for-bit).
// Restricts passes to the exact expanded bounding box around dry-to-dry transitions (radius 4),
// outside which the affine [0.25, 0.5, 0.25] stencil is an exact bit-identical identity.
function blendMixedDryMaterials(matIds: Uint8Array, waterId: number, hasWater: boolean): void {
  const n = TILE_MATERIAL_SAMPLES;
  const maxIdx = n - 1;

  let minX = n;
  let maxX = -1;
  let minY = n;
  let maxY = -1;
  for (let iy = 0; iy < n; iy++) {
    const row = iy * n;
    for (let ix = 0; ix < n; ix++) {
      const idx = row + ix;
      const id = matIds[idx] as number;
      if (hasWater && id === waterId) continue;
      let differs = false;
      if (ix < maxIdx) {
        const rid = matIds[idx + 1] as number;
        if (rid !== id && (!hasWater || rid !== waterId)) {
          differs = true;
          if (ix + 1 > maxX) maxX = ix + 1;
        }
      }
      if (iy < maxIdx) {
        const did = matIds[idx + n] as number;
        if (did !== id && (!hasWater || did !== waterId)) {
          differs = true;
          if (iy + 1 > maxY) maxY = iy + 1;
        }
      }
      if (differs) {
        if (ix < minX) minX = ix;
        if (ix > maxX) maxX = ix;
        if (iy < minY) minY = iy;
        if (iy > maxY) maxY = iy;
      }
    }
  }
  if (maxX < minX) return;

  const y0 = Math.max(0, minY - DRY_BLEND_PASSES);
  const y1 = Math.min(maxY + DRY_BLEND_PASSES, maxIdx);
  const x0 = Math.max(0, minX - DRY_BLEND_PASSES);
  const x1 = Math.min(maxX + DRY_BLEND_PASSES, maxIdx);
  const hx0 = Math.max(x0, 1);
  const hx1 = Math.min(x1, maxIdx - 1);
  const vy0 = Math.max(y0, 1);
  const vy1 = Math.min(y1, maxIdx - 1);
  // Include the 1-row top/bottom halo read by the vertical pass (vy0 - 1 .. vy1 + 1) so
  // `_dry*` never retains stale values from an earlier tile bake on internal transition boxes.
  const hy0 = Math.max(0, vy0 - 1);
  const hy1 = Math.min(maxIdx, vy1 + 1);

  if (!hasWater) {
    // Purely dry mixed tile: sliding registers cut loads 3x and skip every waterId check.
    for (let pass = 0; pass < DRY_BLEND_PASSES; pass++) {
      for (let iy = hy0; iy <= hy1; iy++) {
        const row = iy * n;
        const leftEdge = row + (hx0 - 1);
        const rightEdge = row + (hx1 + 1);
        _dryR[leftEdge] = _workR[leftEdge] as number;
        _dryG[leftEdge] = _workG[leftEdge] as number;
        _dryB[leftEdge] = _workB[leftEdge] as number;
        _dryA[leftEdge] = _workA[leftEdge] as number;
        _dryR[rightEdge] = _workR[rightEdge] as number;
        _dryG[rightEdge] = _workG[rightEdge] as number;
        _dryB[rightEdge] = _workB[rightEdge] as number;
        _dryA[rightEdge] = _workA[rightEdge] as number;
        if (hx0 <= hx1) {
          let lR = _workR[leftEdge] as number;
          let lG = _workG[leftEdge] as number;
          let lB = _workB[leftEdge] as number;
          let lA = _workA[leftEdge] as number;
          let cR = _workR[leftEdge + 1] as number;
          let cG = _workG[leftEdge + 1] as number;
          let cB = _workB[leftEdge + 1] as number;
          let cA = _workA[leftEdge + 1] as number;
          for (let ix = hx0; ix <= hx1; ix++) {
            const idx = row + ix;
            const rR = _workR[idx + 1] as number;
            const rG = _workG[idx + 1] as number;
            const rB = _workB[idx + 1] as number;
            const rA = _workA[idx + 1] as number;
            _dryR[idx] = 0.25 * lR + 0.5 * cR + 0.25 * rR;
            _dryG[idx] = 0.25 * lG + 0.5 * cG + 0.25 * rG;
            _dryB[idx] = 0.25 * lB + 0.5 * cB + 0.25 * rB;
            _dryA[idx] = 0.25 * lA + 0.5 * cA + 0.25 * rA;
            lR = cR;
            lG = cG;
            lB = cB;
            lA = cA;
            cR = rR;
            cG = rG;
            cB = rB;
            cA = rA;
          }
        }
      }
      const topEdgeRow = (vy0 - 1) * n;
      const botEdgeRow = (vy1 + 1) * n;
      for (let ix = x0; ix <= x1; ix++) {
        _workR[topEdgeRow + ix] = _dryR[topEdgeRow + ix] as number;
        _workG[topEdgeRow + ix] = _dryG[topEdgeRow + ix] as number;
        _workB[topEdgeRow + ix] = _dryB[topEdgeRow + ix] as number;
        _workA[topEdgeRow + ix] = _dryA[topEdgeRow + ix] as number;
        _workR[botEdgeRow + ix] = _dryR[botEdgeRow + ix] as number;
        _workG[botEdgeRow + ix] = _dryG[botEdgeRow + ix] as number;
        _workB[botEdgeRow + ix] = _dryB[botEdgeRow + ix] as number;
        _workA[botEdgeRow + ix] = _dryA[botEdgeRow + ix] as number;
      }
      for (let iy = vy0; iy <= vy1; iy++) {
        const row = iy * n;
        for (let ix = x0; ix <= x1; ix++) {
          const idx = row + ix;
          _workR[idx] =
            0.25 * (_dryR[idx - n] as number) +
            0.5 * (_dryR[idx] as number) +
            0.25 * (_dryR[idx + n] as number);
          _workG[idx] =
            0.25 * (_dryG[idx - n] as number) +
            0.5 * (_dryG[idx] as number) +
            0.25 * (_dryG[idx + n] as number);
          _workB[idx] =
            0.25 * (_dryB[idx - n] as number) +
            0.5 * (_dryB[idx] as number) +
            0.25 * (_dryB[idx + n] as number);
          _workA[idx] =
            0.25 * (_dryA[idx - n] as number) +
            0.5 * (_dryA[idx] as number) +
            0.25 * (_dryA[idx + n] as number);
        }
      }
    }
    return;
  }

  for (let pass = 0; pass < DRY_BLEND_PASSES; pass++) {
    // Horizontal pass: ix = 0 and ix = maxIdx keep their values (no inward leak onto vertical seams).
    for (let iy = hy0; iy <= hy1; iy++) {
      const row = iy * n;
      const leftEdge = row + (hx0 - 1);
      const rightEdge = row + (hx1 + 1);
      _dryR[leftEdge] = _workR[leftEdge] as number;
      _dryG[leftEdge] = _workG[leftEdge] as number;
      _dryB[leftEdge] = _workB[leftEdge] as number;
      _dryA[leftEdge] = _workA[leftEdge] as number;
      _dryR[rightEdge] = _workR[rightEdge] as number;
      _dryG[rightEdge] = _workG[rightEdge] as number;
      _dryB[rightEdge] = _workB[rightEdge] as number;
      _dryA[rightEdge] = _workA[rightEdge] as number;
      for (let ix = hx0; ix <= hx1; ix++) {
        const idx = row + ix;
        if ((matIds[idx] as number) === waterId) continue;
        const cR = _workR[idx] as number;
        const cG = _workG[idx] as number;
        const cB = _workB[idx] as number;
        const cA = _workA[idx] as number;
        const lDry = (matIds[idx - 1] as number) !== waterId;
        const rDry = (matIds[idx + 1] as number) !== waterId;
        const lR = lDry ? (_workR[idx - 1] as number) : cR;
        const lG = lDry ? (_workG[idx - 1] as number) : cG;
        const lB = lDry ? (_workB[idx - 1] as number) : cB;
        const lA = lDry ? (_workA[idx - 1] as number) : cA;
        const rR = rDry ? (_workR[idx + 1] as number) : cR;
        const rG = rDry ? (_workG[idx + 1] as number) : cG;
        const rB = rDry ? (_workB[idx + 1] as number) : cB;
        const rA = rDry ? (_workA[idx + 1] as number) : cA;
        _dryR[idx] = 0.25 * lR + 0.5 * cR + 0.25 * rR;
        _dryG[idx] = 0.25 * lG + 0.5 * cG + 0.25 * rG;
        _dryB[idx] = 0.25 * lB + 0.5 * cB + 0.25 * rB;
        _dryA[idx] = 0.25 * lA + 0.5 * cA + 0.25 * rA;
      }
    }
    // Vertical pass: iy = 0 and iy = maxIdx keep their values (no inward leak onto horizontal seams).
    const topEdgeRow = (vy0 - 1) * n;
    const botEdgeRow = (vy1 + 1) * n;
    for (let ix = x0; ix <= x1; ix++) {
      _workR[topEdgeRow + ix] = _dryR[topEdgeRow + ix] as number;
      _workG[topEdgeRow + ix] = _dryG[topEdgeRow + ix] as number;
      _workB[topEdgeRow + ix] = _dryB[topEdgeRow + ix] as number;
      _workA[topEdgeRow + ix] = _dryA[topEdgeRow + ix] as number;
      _workR[botEdgeRow + ix] = _dryR[botEdgeRow + ix] as number;
      _workG[botEdgeRow + ix] = _dryG[botEdgeRow + ix] as number;
      _workB[botEdgeRow + ix] = _dryB[botEdgeRow + ix] as number;
      _workA[botEdgeRow + ix] = _dryA[botEdgeRow + ix] as number;
    }
    for (let iy = vy0; iy <= vy1; iy++) {
      const row = iy * n;
      for (let ix = x0; ix <= x1; ix++) {
        const idx = row + ix;
        if ((matIds[idx] as number) === waterId) continue;
        const cR = _dryR[idx] as number;
        const cG = _dryG[idx] as number;
        const cB = _dryB[idx] as number;
        const cA = _dryA[idx] as number;
        const uDry = (matIds[idx - n] as number) !== waterId;
        const dDry = (matIds[idx + n] as number) !== waterId;
        const uR = uDry ? (_dryR[idx - n] as number) : cR;
        const uG = uDry ? (_dryG[idx - n] as number) : cG;
        const uB = uDry ? (_dryB[idx - n] as number) : cB;
        const uA = uDry ? (_dryA[idx - n] as number) : cA;
        const dR = dDry ? (_dryR[idx + n] as number) : cR;
        const dG = dDry ? (_dryG[idx + n] as number) : cG;
        const dB = dDry ? (_dryB[idx + n] as number) : cB;
        const dA = dDry ? (_dryA[idx + n] as number) : cA;
        _workR[idx] = 0.25 * uR + 0.5 * cR + 0.25 * dR;
        _workG[idx] = 0.25 * uG + 0.5 * cG + 0.25 * dG;
        _workB[idx] = 0.25 * uB + 0.5 * cB + 0.25 * dB;
        _workA[idx] = 0.25 * uA + 0.5 * cA + 0.25 * dA;
      }
    }
  }
}

let _dilR = 0;
let _dilG = 0;
let _dilB = 0;
let _dilA = 0;
let _dilCnt = 0;

function accFilledNeighbor(idx: number): void {
  if ((_filled[idx] as number) === 0) return;
  _dilR += _workR[idx] as number;
  _dilG += _workG[idx] as number;
  _dilB += _workB[idx] as number;
  _dilA += _workA[idx] as number;
  _dilCnt++;
}

/**
 * Computes the dilated coastal color for one unfilled non-corner texel `mIdx = iy * n + ix`
 * using the exact edge-restricted / 4-cardinal-then-4-diagonal rule. Returns true if filled.
 */
function tryFillCoastalTexel(mIdx: number, ix: number, iy: number): boolean {
  const n = TILE_MATERIAL_SAMPLES;
  const maxIdx = n - 1;
  const isXEdge = ix === 0 || ix === maxIdx;
  const isYEdge = iy === 0 || iy === maxIdx;
  if (isXEdge && isYEdge) return false;

  _dilR = 0;
  _dilG = 0;
  _dilB = 0;
  _dilA = 0;
  _dilCnt = 0;

  if (isXEdge) {
    accFilledNeighbor(mIdx - n);
    accFilledNeighbor(mIdx + n);
  } else if (isYEdge) {
    accFilledNeighbor(mIdx - 1);
    accFilledNeighbor(mIdx + 1);
  } else {
    const u = mIdx - n;
    const d = mIdx + n;
    accFilledNeighbor(mIdx - 1);
    accFilledNeighbor(mIdx + 1);
    accFilledNeighbor(u);
    accFilledNeighbor(d);
    if (_dilCnt === 0) {
      accFilledNeighbor(u - 1);
      accFilledNeighbor(u + 1);
      accFilledNeighbor(d - 1);
      accFilledNeighbor(d + 1);
    }
  }

  if (_dilCnt === 0) return false;
  const inv = 1 / _dilCnt;
  _workR[mIdx] = _dilR * inv;
  _workG[mIdx] = _dilG * inv;
  _workB[mIdx] = _dilB * inv;
  _workA[mIdx] = _dilA * inv;
  return true;
}

/** Enqueues unfilled 8-neighbors of newly filled texels for the next BFS dilation wave. */
function collectNextFrontier(
  newlyFilled: Uint16Array,
  newCount: number,
  outFrontier: Uint16Array,
): number {
  const n = TILE_MATERIAL_SAMPLES;
  const maxIdx = n - 1;
  const stamp = nextDilationStamp();
  let fLen = 0;
  for (let k = 0; k < newCount; k++) {
    const idx = newlyFilled[k] as number;
    const iy = (idx / n) | 0;
    const ix = idx - iy * n;
    const y0 = iy > 0 ? iy - 1 : 0;
    const y1 = iy < maxIdx ? iy + 1 : maxIdx;
    const x0 = ix > 0 ? ix - 1 : 0;
    const x1 = ix < maxIdx ? ix + 1 : maxIdx;
    for (let ny = y0; ny <= y1; ny++) {
      const nRow = ny * n;
      for (let nx = x0; nx <= x1; nx++) {
        const nIdx = nRow + nx;
        if ((_filled[nIdx] as number) === 0 && (_queuedStamp[nIdx] as number) !== stamp) {
          _queuedStamp[nIdx] = stamp;
          outFrontier[fLen++] = nIdx;
        }
      }
    }
  }
  return fLen;
}

/** Direct edge-only scan for remaining unfilled border water texels within 4 texels of land. */
function applyBoundaryCoastalFallback(
  matIds: Uint8Array,
  waterId: number,
  linearPalette: Float32Array,
  coastalFallbackId: number,
): void {
  const n = TILE_MATERIAL_SAMPLES;
  const maxIdx = n - 1;
  const fbOff = coastalFallbackId * 4;
  const fbR = linearPalette[fbOff] ?? 0.55;
  const fbG = linearPalette[fbOff + 1] ?? 0.45;
  const fbB = linearPalette[fbOff + 2] ?? 0.3;
  const fbA = linearPalette[fbOff + 3] ?? 0.9;

  // Evaluate the 4 corners before non-corner edge fallback so corners depend only on the
  // edge-consistent dilation state and stay symmetric across all 4 corners.
  const fillCorner = (ix: number, iy: number, dx: number, dy: number): void => {
    const mIdx = iy * n + ix;
    if ((_filled[mIdx] as number) !== 0) return;
    if (
      (_filled[iy * n + (ix + dx)] as number) !== 0 ||
      (_filled[(iy + dy) * n + ix] as number) !== 0 ||
      (_filled[(iy + dy) * n + (ix + dx)] as number) !== 0
    ) {
      _workR[mIdx] = fbR;
      _workG[mIdx] = fbG;
      _workB[mIdx] = fbB;
      _workA[mIdx] = fbA;
      _filled[mIdx] = 1;
    }
  };
  fillCorner(0, 0, 1, 1);
  fillCorner(maxIdx, 0, -1, 1);
  fillCorner(0, maxIdx, 1, -1);
  fillCorner(maxIdx, maxIdx, -1, -1);

  const fillNonCornerEdge = (ix: number, iy: number): void => {
    const mIdx = iy * n + ix;
    if ((_filled[mIdx] as number) !== 0) return;
    const y0 = iy > 4 ? iy - 4 : 0;
    const y1 = Math.min(iy + 4, maxIdx);
    const x0 = ix > 4 ? ix - 4 : 0;
    const x1 = Math.min(ix + 4, maxIdx);
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    let aSum = 0;
    let cnt = 0;
    for (let ny = y0; ny <= y1; ny++) {
      const row = ny * n;
      for (let nx = x0; nx <= x1; nx++) {
        const nId = matIds[row + nx] as number;
        if (nId !== waterId) {
          const po = nId * 4;
          rSum += linearPalette[po] as number;
          gSum += linearPalette[po + 1] as number;
          bSum += linearPalette[po + 2] as number;
          aSum += linearPalette[po + 3] as number;
          cnt++;
        }
      }
    }
    if (cnt > 0) {
      const inv = 1 / cnt;
      _workR[mIdx] = rSum * inv;
      _workG[mIdx] = gSum * inv;
      _workB[mIdx] = bSum * inv;
      _workA[mIdx] = aSum * inv;
      _filled[mIdx] = 1;
    }
  };

  for (let ix = 1; ix < maxIdx; ix++) {
    fillNonCornerEdge(ix, 0);
    fillNonCornerEdge(ix, maxIdx);
  }
  for (let iy = 1; iy < maxIdx; iy++) {
    fillNonCornerEdge(0, iy);
    fillNonCornerEdge(maxIdx, iy);
  }
}

/** Runs mixed dry feathering, coastal BFS dilation, boundary fallback, and sRGB RGBA8 output. */
export function bakeMixedAndCoastalMaterialBytes(
  matIds: Uint8Array,
  waterId: number,
  hasWater: boolean,
  hasMixedDry: boolean,
  preserveSeabed: boolean,
  linearPalette: Float32Array,
  paletteBytes: Uint8Array,
  paletteU32: Uint32Array,
  coastalFallbackId: number,
  materialScratch: Uint8Array,
  materialScratchU32: Uint32Array,
): void {
  for (let i = 0; i < TEXEL_COUNT; i++) {
    const id = matIds[i] as number;
    if (id !== waterId) {
      const po = id * 4;
      _workR[i] = linearPalette[po] as number;
      _workG[i] = linearPalette[po + 1] as number;
      _workB[i] = linearPalette[po + 2] as number;
      _workA[i] = linearPalette[po + 3] as number;
      _filled[i] = 1;
    } else {
      _filled[i] = 0;
    }
  }

  if (hasMixedDry) {
    blendMixedDryMaterials(matIds, waterId, hasWater);
  }

  if (hasWater) {
    const n = TILE_MATERIAL_SAMPLES;
    let newCount = 0;
    for (let iy = 0; iy < n; iy++) {
      const mRow = iy * n;
      for (let ix = 0; ix < n; ix++) {
        const mIdx = mRow + ix;
        if ((_filled[mIdx] as number) !== 0) continue;
        if (tryFillCoastalTexel(mIdx, ix, iy)) {
          _newlyFilled[newCount++] = mIdx;
        }
      }
    }
    for (let k = 0; k < newCount; k++) {
      _filled[_newlyFilled[k] as number] = 1;
    }

    let frontier = _frontierA;
    let nextFrontier = _frontierB;
    let frontierLen = newCount > 0 ? collectNextFrontier(_newlyFilled, newCount, frontier) : 0;

    for (let pass = 1; pass < COAST_DILATION_RADIUS && frontierLen > 0; pass++) {
      newCount = 0;
      for (let k = 0; k < frontierLen; k++) {
        const mIdx = frontier[k] as number;
        if ((_filled[mIdx] as number) !== 0) continue;
        const iy = (mIdx / n) | 0;
        const ix = mIdx - iy * n;
        if (tryFillCoastalTexel(mIdx, ix, iy)) {
          _newlyFilled[newCount++] = mIdx;
        }
      }
      if (newCount === 0) break;
      for (let k = 0; k < newCount; k++) {
        _filled[_newlyFilled[k] as number] = 1;
      }
      if (pass + 1 < COAST_DILATION_RADIUS) {
        frontierLen = collectNextFrontier(_newlyFilled, newCount, nextFrontier);
        const tmp = frontier;
        frontier = nextFrontier;
        nextFrontier = tmp;
      }
    }

    if (!preserveSeabed) {
      applyBoundaryCoastalFallback(matIds, waterId, linearPalette, coastalFallbackId);
    }
  }

  if (!hasWater) {
    for (let i = 0; i < TEXEL_COUNT; i++) {
      const do_ = i * 4;
      const aVal = _workA[i] as number;
      materialScratch[do_] = fastLinearToSrgbByte(_workR[i] as number);
      materialScratch[do_ + 1] = fastLinearToSrgbByte(_workG[i] as number);
      materialScratch[do_ + 2] = fastLinearToSrgbByte(_workB[i] as number);
      materialScratch[do_ + 3] = aVal <= 0 ? 0 : aVal >= 1 ? 255 : (aVal * 255 + 0.5) | 0;
    }
    return;
  }

  const waterU32 = paletteU32[waterId] ?? 0;
  const waterSo = waterId * 4;
  const w0 = paletteBytes[waterSo] ?? 0;
  const w1 = paletteBytes[waterSo + 1] ?? 0;
  const w2 = paletteBytes[waterSo + 2] ?? 0;
  const w3 = paletteBytes[waterSo + 3] ?? 0;
  for (let i = 0; i < TEXEL_COUNT; i++) {
    if ((_filled[i] as number) !== 0) {
      const do_ = i * 4;
      const aVal = _workA[i] as number;
      materialScratch[do_] = fastLinearToSrgbByte(_workR[i] as number);
      materialScratch[do_ + 1] = fastLinearToSrgbByte(_workG[i] as number);
      materialScratch[do_ + 2] = fastLinearToSrgbByte(_workB[i] as number);
      materialScratch[do_ + 3] = aVal <= 0 ? 0 : aVal >= 1 ? 255 : (aVal * 255 + 0.5) | 0;
    } else if (IS_LITTLE_ENDIAN) {
      materialScratchU32[i] = waterU32;
    } else {
      const do_ = i * 4;
      materialScratch[do_] = w0;
      materialScratch[do_ + 1] = w1;
      materialScratch[do_ + 2] = w2;
      materialScratch[do_ + 3] = w3;
    }
  }
}
