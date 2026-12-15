// Scanline-narrowed pure-TS SDF rasterizers for `buildStampAtlasTextureTs`.

export const MARGIN_SCALE = 0.92;

export function sdBox(
  px: number,
  py: number,
  cx: number,
  cy: number,
  hx: number,
  hy: number,
): number {
  const dx = Math.abs(px - cx) - hx;
  const dy = Math.abs(py - cy) - hy;
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(dx, dy), 0);
}

function coordToPxMin(c: number, cell: number): number {
  return Math.max(0, Math.floor((c * MARGIN_SCALE + 1) * 0.5 * cell));
}

function coordToPxMax(c: number, cell: number): number {
  return Math.min(cell - 1, Math.ceil((c * MARGIN_SCALE + 1) * 0.5 * cell));
}

function yToPyMin(yTop: number, cell: number): number {
  return Math.max(0, Math.floor((1 - yTop * MARGIN_SCALE) * 0.5 * cell));
}

function yToPyMax(yBot: number, cell: number): number {
  return Math.min(cell - 1, Math.ceil((1 - yBot * MARGIN_SCALE) * 0.5 * cell));
}

function rasterSegment(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  r: number,
  pad: number,
): void {
  const expand = r + pad;
  const x0 = coordToPxMin(Math.min(ax, bx) - expand, cell);
  const x1 = coordToPxMax(Math.max(ax, bx) + expand, cell);
  const y0 = yToPyMin(Math.max(ay, by) + expand, cell);
  const y1 = yToPyMax(Math.min(ay, by) - expand, cell);
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const invDenom = denom > 1e-12 ? 1 / denom : 0;
  const maxDistSq = expand * expand;
  const halfCell = 0.5 * cell;
  const pxScale = halfCell * MARGIN_SCALE;

  if (Math.abs(bax) <= 1e-6) {
    for (let py = y0; py <= y1; py++) {
      const pay = (nyArr[py] as number) - ay;
      let h = pay * bay * invDenom;
      if (h < 0) h = 0;
      else if (h > 1) h = 1;
      const dy = pay - bay * h;
      const dySq = dy * dy;
      if (dySq > maxDistSq) continue;
      const dxMax = Math.sqrt(maxDistSq - dySq);
      const rx0 = Math.max(x0, Math.floor((ax - dxMax) * pxScale + halfCell));
      const rx1 = Math.min(x1, Math.ceil((ax + dxMax) * pxScale + halfCell));
      const row = py * cell;
      for (let px = rx0; px <= rx1; px++) {
        const dx = (nxArr[px] as number) - ax;
        const dSq = dx * dx + dySq;
        if (dSq <= maxDistSq) {
          const d = Math.sqrt(dSq) - r;
          const idx = row + px;
          if (d < (buf[idx] as number)) buf[idx] = d;
        }
      }
    }
    return;
  }

  const invBay = Math.abs(bay) > 1e-6 ? 1 / bay : 0;
  for (let py = y0; py <= y1; py++) {
    const pay = (nyArr[py] as number) - ay;
    const payBay = pay * bay;
    let rx0 = x0;
    let rx1 = x1;
    if (invBay !== 0) {
      let tA = (pay - expand) * invBay;
      let tB = (pay + expand) * invBay;
      if (tA > tB) {
        const tmp = tA;
        tA = tB;
        tB = tmp;
      }
      if (tA < 0) tA = 0;
      if (tB > 1) tB = 1;
      const xA = ax + tA * bax;
      const xB = ax + tB * bax;
      const c0 = Math.floor((Math.min(xA, xB) - expand) * pxScale + halfCell);
      const c1 = Math.ceil((Math.max(xA, xB) + expand) * pxScale + halfCell);
      if (c0 > rx0) rx0 = c0;
      if (c1 < rx1) rx1 = c1;
    }
    const row = py * cell;
    for (let px = rx0; px <= rx1; px++) {
      const pax = (nxArr[px] as number) - ax;
      let h = (pax * bax + payBay) * invDenom;
      if (h < 0) h = 0;
      else if (h > 1) h = 1;
      const dx = pax - bax * h;
      const dy = pay - bay * h;
      const dSq = dx * dx + dy * dy;
      if (dSq <= maxDistSq) {
        const d = Math.sqrt(dSq) - r;
        const idx = row + px;
        if (d < (buf[idx] as number)) buf[idx] = d;
      }
    }
  }
}

function rasterCircle(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  cx: number,
  cy: number,
  r: number,
  pad: number,
): void {
  const expand = r + pad;
  const x0 = coordToPxMin(cx - expand, cell);
  const x1 = coordToPxMax(cx + expand, cell);
  const y0 = yToPyMin(cy + expand, cell);
  const y1 = yToPyMax(cy - expand, cell);
  const maxDistSq = expand * expand;
  const halfCell = 0.5 * cell;
  const pxScale = halfCell * MARGIN_SCALE;
  for (let py = y0; py <= y1; py++) {
    const dy = (nyArr[py] as number) - cy;
    const dySq = dy * dy;
    const rem = maxDistSq - dySq;
    if (rem < 0) continue;
    const dxLim = Math.sqrt(rem);
    const rx0 = Math.max(x0, Math.floor((cx - dxLim) * pxScale + halfCell));
    const rx1 = Math.min(x1, Math.ceil((cx + dxLim) * pxScale + halfCell));
    const row = py * cell;
    for (let px = rx0; px <= rx1; px++) {
      const dx = (nxArr[px] as number) - cx;
      const dSq = dx * dx + dySq;
      if (dSq <= maxDistSq) {
        const d = Math.sqrt(dSq) - r;
        const idx = row + px;
        if (d < (buf[idx] as number)) buf[idx] = d;
      }
    }
  }
}

function rasterEllipse(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  pad: number,
): void {
  const x0 = coordToPxMin(cx - rx - pad, cell);
  const x1 = coordToPxMax(cx + rx + pad, cell);
  const y0 = yToPyMin(cy + ry + pad, cell);
  const y1 = yToPyMax(cy - ry - pad, cell);
  const invRx = 1 / rx;
  const invRy = 1 / ry;
  const minR = Math.min(rx, ry);
  for (let py = y0; py <= y1; py++) {
    const ey = ((nyArr[py] as number) - cy) * invRy;
    const eySq = ey * ey;
    const row = py * cell;
    for (let px = x0; px <= x1; px++) {
      const ex = ((nxArr[px] as number) - cx) * invRx;
      const d = (Math.sqrt(ex * ex + eySq) - 1) * minR;
      const idx = row + px;
      if (d < (buf[idx] as number)) buf[idx] = d;
    }
  }
}

function rasterBox(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  cx: number,
  cy: number,
  hx: number,
  hy: number,
  pad: number,
): void {
  const x0 = coordToPxMin(cx - hx - pad, cell);
  const x1 = coordToPxMax(cx + hx + pad, cell);
  const y0 = yToPyMin(cy + hy + pad, cell);
  const y1 = yToPyMax(cy - hy - pad, cell);
  for (let py = y0; py <= y1; py++) {
    const dy = Math.abs((nyArr[py] as number) - cy) - hy;
    const oy = Math.max(dy, 0);
    const oySq = oy * oy;
    const row = py * cell;
    for (let px = x0; px <= x1; px++) {
      const dx = Math.abs((nxArr[px] as number) - cx) - hx;
      const ox = Math.max(dx, 0);
      const m = Math.max(dx, dy);
      const d = Math.sqrt(ox * ox + oySq) + Math.min(m, 0);
      const idx = row + px;
      if (d < (buf[idx] as number)) buf[idx] = d;
    }
  }
}

function rasterRingSpan(
  buf: Float32Array,
  nxArr: Float32Array,
  row: number,
  px0: number,
  px1: number,
  cx: number,
  dySq: number,
  outerSq: number,
  innerSq: number,
  r: number,
  halfThick: number,
  clipD: number,
): void {
  for (let px = px0; px <= px1; px++) {
    const dx = (nxArr[px] as number) - cx;
    const dSq = dx * dx + dySq;
    if (dSq > outerSq || dSq < innerSq) continue;
    const ringD = Math.abs(Math.sqrt(dSq) - r) - halfThick;
    const d = Math.max(ringD, clipD);
    const idx = row + px;
    if (d < (buf[idx] as number)) buf[idx] = d;
  }
}

function rasterRing(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  cx: number,
  cy: number,
  r: number,
  halfThick: number,
  pad: number,
  clipYMin = -2,
): void {
  const outer = r + halfThick + pad;
  const inner = Math.max(0, r - halfThick - pad);
  const outerSq = outer * outer;
  const innerSq = inner * inner;
  const x0 = coordToPxMin(cx - outer, cell);
  const x1 = coordToPxMax(cx + outer, cell);
  const y0 = yToPyMin(cy + outer, cell);
  const y1 = yToPyMax(Math.max(cy - outer, clipYMin - pad), cell);
  const halfCell = 0.5 * cell;
  const pxScale = halfCell * MARGIN_SCALE;
  for (let py = y0; py <= y1; py++) {
    const y = nyArr[py] as number;
    const dy = y - cy;
    const dySq = dy * dy;
    if (dySq > outerSq) continue;
    const dxOut = Math.sqrt(outerSq - dySq);
    const rx0 = Math.max(x0, Math.floor((cx - dxOut) * pxScale + halfCell));
    const rx1 = Math.min(x1, Math.ceil((cx + dxOut) * pxScale + halfCell));
    const clipD = clipYMin > -1.5 ? clipYMin - y : -10;
    const row = py * cell;
    if (dySq < innerSq) {
      const dxIn = Math.sqrt(innerSq - dySq);
      const hx0 = Math.min(rx1, Math.ceil((cx - dxIn) * pxScale + halfCell));
      const hx1 = Math.max(rx0, Math.floor((cx + dxIn) * pxScale + halfCell));
      if (hx0 < hx1) {
        rasterRingSpan(buf, nxArr, row, rx0, hx0, cx, dySq, outerSq, innerSq, r, halfThick, clipD);
        rasterRingSpan(buf, nxArr, row, hx1, rx1, cx, dySq, outerSq, innerSq, r, halfThick, clipD);
        continue;
      }
    }
    rasterRingSpan(buf, nxArr, row, rx0, rx1, cx, dySq, outerSq, innerSq, r, halfThick, clipD);
  }
}

function rasterWave(
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  yOff: number,
  pad: number,
): void {
  const x0 = coordToPxMin(-0.64 - 0.05 - pad, cell);
  const x1 = coordToPxMax(0.64 + 0.05 + pad, cell);
  const y0 = yToPyMin(yOff + 0.075 + 0.05 + pad, cell);
  const y1 = yToPyMax(yOff - 0.075 - 0.05 - pad, cell);
  const expand = 0.05 + pad;
  const maxDistSq = expand * expand;
  const halfCell = 0.5 * cell;
  for (let px = x0; px <= x1; px++) {
    const x = nxArr[px] as number;
    const wy = yOff + 0.075 * Math.sin(x * 7.2);
    const dx = Math.max(Math.abs(x) - 0.64, 0);
    const dxSq = dx * dx;
    const rem = maxDistSq - dxSq;
    if (rem < 0) continue;
    const dyLim = Math.sqrt(rem);
    const ry0 = Math.max(y0, Math.floor((1 - (wy + dyLim) * MARGIN_SCALE) * halfCell));
    const ry1 = Math.min(y1, Math.ceil((1 - (wy - dyLim) * MARGIN_SCALE) * halfCell));
    for (let py = ry0; py <= ry1; py++) {
      const dy = (nyArr[py] as number) - wy;
      const dSq = dxSq + dy * dy;
      if (dSq <= maxDistSq) {
        const d = Math.sqrt(dSq) - 0.05;
        const idx = py * cell + px;
        if (d < (buf[idx] as number)) buf[idx] = d;
      }
    }
  }
}

/** Evaluates and stores the SDF distance field for one stamp tile (`0..15`). */
export function rasterTileSdf(
  tileIndex: number,
  buf: Float32Array,
  nxArr: Float32Array,
  nyArr: Float32Array,
  cell: number,
  pad: number,
): void {
  buf.fill(10);
  switch (tileIndex) {
    case 0:
      rasterEllipse(buf, nxArr, nyArr, cell, 0.02, -0.22, 0.3, 0.28, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.25, -0.22, -0.56, 0.08, 0.085, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.18, 0.02, -0.34, 0.56, 0.072, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.02, 0.06, -0.04, 0.68, 0.074, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.14, 0.03, 0.22, 0.6, 0.07, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.27, -0.08, 0.48, 0.38, 0.062, pad);
      return;
    case 1:
      rasterSegment(buf, nxArr, nyArr, cell, -0.66, 0.0, 0.56, 0.0, 0.065, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.16, 0.38, 0.64, 0.0, 0.065, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.16, -0.38, 0.64, 0.0, 0.065, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.68, 0.22, -0.44, 0.0, 0.05, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.68, -0.22, -0.44, 0.0, 0.05, pad);
      return;
    case 2:
      rasterWave(buf, nxArr, nyArr, cell, 0.42, pad);
      rasterWave(buf, nxArr, nyArr, cell, 0.16, pad);
      rasterWave(buf, nxArr, nyArr, cell, -0.1, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.3, -0.36, -0.3, -0.66, 0.048, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.36, 0.0, -0.66, 0.048, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.3, -0.36, 0.3, -0.66, 0.048, pad);
      return;
    case 3:
      rasterSegment(buf, nxArr, nyArr, cell, -0.62, -0.34, 0.0, 0.58, 0.068, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.62, -0.34, 0.0, 0.58, 0.068, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.7, -0.36, 0.7, -0.36, 0.055, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, -0.05, 0.14, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.22, -0.58, 0.22, -0.58, 0.045, pad);
      return;
    case 4:
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.66, -0.66, -0.5, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.66, 0.66, -0.5, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.66, -0.5, 0.66, -0.5, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.28, 0.0, -0.1, 0.062, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, -0.31, 0.075, pad);
      return;
    case 5:
      rasterRing(buf, nxArr, nyArr, cell, 0.0, -0.32, 0.72, 0.068, pad, -0.34);
      rasterRing(buf, nxArr, nyArr, cell, 0.0, -0.32, 0.56, 0.032, pad, -0.34);
      rasterSegment(buf, nxArr, nyArr, cell, -0.74, -0.34, 0.74, -0.34, 0.05, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, -0.02, 0.11, pad);
      return;
    case 6: {
      const expand = 0.38 + pad;
      const maxRSq = expand * expand;
      const x0 = coordToPxMin(-expand, cell);
      const x1 = coordToPxMax(expand, cell);
      const y0 = yToPyMin(expand, cell);
      const y1 = yToPyMax(-expand, cell);
      const halfCell = 0.5 * cell;
      const pxScale = halfCell * MARGIN_SCALE;
      for (let py = y0; py <= y1; py++) {
        const y = nyArr[py] as number;
        const rem = maxRSq - y * y;
        if (rem < 0) continue;
        const dxLim = Math.sqrt(rem);
        const rx0 = Math.max(x0, Math.floor(-dxLim * pxScale + halfCell));
        const rx1 = Math.min(x1, Math.ceil(dxLim * pxScale + halfCell));
        const row = py * cell;
        for (let px = rx0; px <= rx1; px++) {
          const x = nxArr[px] as number;
          const sun = Math.sqrt(x * x + y * y) - 0.38;
          if (sun > pad) continue;
          buf[row + px] = Math.max(sun, -sdBox(x, y, 0.08, 0.04, 0.22, 0.22));
        }
      }
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.52, 0.0, 0.74, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.52, 0.0, -0.74, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.52, 0.0, -0.74, 0.0, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.52, 0.0, 0.74, 0.0, 0.046, pad);
      return;
    }
    case 7:
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.66, 0.0, 0.62, 0.048, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.26, -0.44, -0.02, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.26, 0.44, -0.02, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.08, -0.38, 0.34, 0.058, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.08, 0.38, 0.34, 0.058, pad);
      rasterEllipse(buf, nxArr, nyArr, cell, 0.0, 0.56, 0.13, 0.17, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.32, -0.66, 0.32, -0.66, 0.042, pad);
      return;
    case 8: {
      const bound = (0.052 + pad) * Math.SQRT2;
      const lim = 0.66 + bound;
      const x0 = coordToPxMin(-lim, cell);
      const x1 = coordToPxMax(lim, cell);
      const y0 = yToPyMin(lim, cell);
      const y1 = yToPyMax(-lim, cell);
      const halfCell = 0.5 * cell;
      const pxScale = halfCell * MARGIN_SCALE;
      for (let py = y0; py <= y1; py++) {
        const ay = Math.abs(nyArr[py] as number);
        const xOut = 0.66 + bound - ay;
        if (xOut < 0) continue;
        const rx0 = Math.max(x0, Math.floor(-xOut * pxScale + halfCell));
        const rx1 = Math.min(x1, Math.ceil(xOut * pxScale + halfCell));
        const xIn = 0.66 - bound - ay;
        const row = py * cell;
        const evalSpan = (s0: number, s1: number) => {
          for (let px = s0; px <= s1; px++) {
            const ax = Math.abs(nxArr[px] as number);
            const d = Math.abs(ax + ay - 0.66) * Math.SQRT1_2 - 0.052;
            if (d <= pad) buf[row + px] = d;
          }
        };
        if (xIn > 0) {
          const hx0 = Math.min(rx1, Math.ceil(-xIn * pxScale + halfCell));
          const hx1 = Math.max(rx0, Math.floor(xIn * pxScale + halfCell));
          if (hx0 < hx1) {
            evalSpan(rx0, hx0);
            evalSpan(hx1, rx1);
            continue;
          }
        }
        evalSpan(rx0, rx1);
      }
      rasterSegment(buf, nxArr, nyArr, cell, -0.34, 0.16, 0.34, 0.16, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.42, 0.0, 0.42, 0.0, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.34, -0.16, 0.34, -0.16, 0.046, pad);
      return;
    }
    case 9: {
      const bound = 0.052 + pad;
      const lim = 0.62 + bound;
      const x0 = coordToPxMin(-lim, cell);
      const x1 = coordToPxMax(lim, cell);
      const y0 = yToPyMin(lim, cell);
      const y1 = yToPyMax(-lim, cell);
      const halfCell = 0.5 * cell;
      const pxScale = halfCell * MARGIN_SCALE;
      const octInDiag = (0.62 - bound) * Math.SQRT2;
      for (let py = y0; py <= y1; py++) {
        const ay = Math.abs(nyArr[py] as number);
        const row = py * cell;
        const xIn = ay < 0.62 - bound ? Math.min(0.62 - bound, octInDiag - ay) : 0;
        const evalSpan = (s0: number, s1: number) => {
          for (let px = s0; px <= s1; px++) {
            const ax = Math.abs(nxArr[px] as number);
            const outer = Math.max(ax, ay, (ax + ay) * Math.SQRT1_2) - 0.62;
            const d = Math.abs(outer) - 0.052;
            if (d <= pad) buf[row + px] = d;
          }
        };
        if (xIn > 0) {
          const hx0 = Math.min(x1, Math.ceil(-xIn * pxScale + halfCell));
          const hx1 = Math.max(x0, Math.floor(xIn * pxScale + halfCell));
          if (hx0 < hx1) {
            evalSpan(x0, hx0);
            evalSpan(hx1, x1);
            continue;
          }
        }
        evalSpan(x0, x1);
      }
      rasterSegment(buf, nxArr, nyArr, cell, -0.58, 0.0, -0.22, 0.0, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.22, 0.0, 0.58, 0.0, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.58, 0.0, -0.22, 0.046, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.22, 0.0, 0.58, 0.046, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, 0.0, 0.14, pad);
      return;
    }
    case 10:
      rasterSegment(buf, nxArr, nyArr, cell, -0.48, -0.62, -0.48, 0.46, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.48, -0.62, 0.48, 0.46, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.56, 0.52, 0.56, 0.52, 0.062, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.2, 0.04, 0.0, 0.26, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.2, 0.04, 0.0, 0.26, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.46, 0.0, 0.22, 0.048, pad);
      return;
    case 11:
      rasterBox(buf, nxArr, nyArr, cell, -0.5, -0.06, 0.12, 0.16, pad);
      rasterBox(buf, nxArr, nyArr, cell, -0.17, 0.2, 0.12, 0.16, pad);
      rasterBox(buf, nxArr, nyArr, cell, 0.17, 0.2, 0.12, 0.16, pad);
      rasterBox(buf, nxArr, nyArr, cell, 0.5, -0.06, 0.12, 0.16, pad);
      rasterRing(buf, nxArr, nyArr, cell, 0.0, -0.68, 0.72, 0.036, pad, -0.32);
      return;
    case 12:
      rasterBox(buf, nxArr, nyArr, cell, 0.0, -0.48, 0.68, 0.08, pad);
      rasterBox(buf, nxArr, nyArr, cell, 0.0, -0.22, 0.48, 0.08, pad);
      rasterBox(buf, nxArr, nyArr, cell, 0.0, 0.04, 0.3, 0.08, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.62, -0.26, 0.22, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, 0.62, 0.26, 0.22, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.26, 0.22, 0.26, 0.22, 0.052, pad);
      return;
    case 13:
      rasterRing(buf, nxArr, nyArr, cell, 0.0, -0.28, 0.6, 0.062, pad, -0.32);
      rasterSegment(buf, nxArr, nyArr, cell, -0.68, -0.34, 0.68, -0.34, 0.058, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.34, -0.58, 0.34, -0.58, 0.048, pad);
      rasterCircle(buf, nxArr, nyArr, cell, 0.0, 0.02, 0.14, pad);
      return;
    case 14: {
      const bound = 0.052 + pad;
      const limX = (0.58 + bound) / 0.866;
      const limY = 0.58 + bound;
      const x0 = coordToPxMin(-limX, cell);
      const x1 = coordToPxMax(limX, cell);
      const y0 = yToPyMin(limY, cell);
      const y1 = yToPyMax(-limY, cell);
      const halfCell = 0.5 * cell;
      const pxScale = halfCell * MARGIN_SCALE;
      const invSqrt3Half = 1 / 0.866;
      for (let py = y0; py <= y1; py++) {
        const ay = Math.abs(nyArr[py] as number);
        const row = py * cell;
        const xOut = (0.58 + bound - ay * 0.5) * invSqrt3Half;
        const rx0 = Math.max(x0, Math.floor(-xOut * pxScale + halfCell));
        const rx1 = Math.min(x1, Math.ceil(xOut * pxScale + halfCell));
        const xIn = ay < 0.58 - bound ? (0.58 - bound - ay * 0.5) * invSqrt3Half : 0;
        const evalSpan = (s0: number, s1: number) => {
          for (let px = s0; px <= s1; px++) {
            const ax = Math.abs(nxArr[px] as number);
            const hex = Math.max(ax * 0.866 + ay * 0.5, ay) - 0.58;
            const d = Math.abs(hex) - 0.052;
            if (d <= pad) buf[row + px] = d;
          }
        };
        if (xIn > 0) {
          const hx0 = Math.min(rx1, Math.ceil(-xIn * pxScale + halfCell));
          const hx1 = Math.max(rx0, Math.floor(xIn * pxScale + halfCell));
          if (hx0 < hx1) {
            evalSpan(rx0, hx0);
            evalSpan(hx1, rx1);
            continue;
          }
        }
        evalSpan(rx0, rx1);
      }
      rasterSegment(buf, nxArr, nyArr, cell, -0.54, 0.52, 0.54, -0.52, 0.058, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.18, -0.2, 0.22, 0.22, 0.048, pad);
      return;
    }
    default:
      rasterSegment(buf, nxArr, nyArr, cell, -0.68, 0.0, 0.68, 0.0, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, 0.0, -0.68, 0.0, 0.68, 0.052, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.46, -0.46, 0.46, 0.46, 0.042, pad);
      rasterSegment(buf, nxArr, nyArr, cell, -0.46, 0.46, 0.46, -0.46, 0.042, pad);
      rasterRing(buf, nxArr, nyArr, cell, 0.0, 0.0, 0.28, 0.048, pad);
      return;
  }
}
