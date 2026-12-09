// A picture of one province's network for review by eye (task definition of done). Pure:
// returns RGBA pixels; `preview.test.ts` writes them as PNG files when asked to.

import { dhypot, dlog } from '@arcward/detmath';
import { FEATURE_KIND } from './features.ts';
import { LAKE_CLOSED, LAKE_SALTY } from './lakes.ts';
import {
  CELL_BRAIDED,
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  DOWN_DI,
  DOWN_DJ,
  type WaterNetwork,
} from './tree.ts';

export interface Picture {
  width: number;
  height: number;
  rgba: Uint8Array;
}

type Rgb = readonly [number, number, number];

function landColour(h: number): Rgb {
  const stops: [number, Rgb][] = [
    [0, [92, 128, 70]],
    [200, [126, 150, 84]],
    [600, [160, 140, 96]],
    [1200, [140, 116, 92]],
    [2200, [190, 186, 180]],
    [3200, [245, 245, 245]],
  ];
  if (!Number.isFinite(h) || h <= 0) return stops[0]?.[1] as Rgb;
  for (let i = 1; i < stops.length; i++) {
    const [h1, c1] = stops[i] as [number, Rgb];
    const [h0, c0] = stops[i - 1] as [number, Rgb];
    if (h <= h1) {
      const t = (h - h0) / (h1 - h0);
      return [
        c0[0] + (c1[0] - c0[0]) * t,
        c0[1] + (c1[1] - c0[1]) * t,
        c0[2] + (c1[2] - c0[2]) * t,
      ];
    }
  }
  return stops[stops.length - 1]?.[1] as Rgb;
}

/** Draw the network: ground shaded by height, sea, lakes, channels by discharge, features. */
export function renderNetwork(net: WaterNetwork, maxSide = 900): Picture {
  if (
    !net ||
    !Number.isInteger(net.nx) ||
    net.nx <= 0 ||
    !Number.isInteger(net.ny) ||
    net.ny <= 0
  ) {
    return { width: 0, height: 0, rgba: new Uint8Array(0) };
  }
  const safeMaxSide = Number.isFinite(maxSide) && maxSide > 0 ? maxSide : 900;
  const px = Math.max(2, Math.floor(safeMaxSide / Math.max(net.nx, net.ny)));
  const width = net.nx * px;
  const height = net.ny * px;
  const rgba = new Uint8Array(width * height * 4);
  // u grows downward in the image would mirror the ring; draw u upward.
  const put = (x: number, y: number, c: Rgb) => {
    const xi = Math.round(x);
    const yi = Math.round(height - 1 - y);
    if (xi < 0 || yi < 0 || xi >= width || yi >= height) return;
    const o = (yi * width + xi) * 4;
    rgba[o] = c[0];
    rgba[o + 1] = c[1];
    rgba[o + 2] = c[2];
    rgba[o + 3] = 255;
  };
  const disc = (x: number, y: number, r: number, c: Rgb) => {
    const r2 = r * r;
    for (let dy = -Math.ceil(r); dy <= Math.ceil(r); dy++) {
      for (let dx = -Math.ceil(r); dx <= Math.ceil(r); dx++) {
        if (dx * dx + dy * dy <= r2) put(x + dx, y + dy, c);
      }
    }
  };

  for (let j = 0; j < net.ny; j++) {
    for (let i = 0; i < net.nx; i++) {
      const idx = j * net.nx + i;
      const f = net.flags[idx] as number;
      let c: Rgb = [40, 40, 46];
      if (f & CELL_IN) {
        const g = net.groundM[idx] as number;
        c = landColour(g);
        if (f & CELL_SEA) {
          const d = Math.min(1, -g / 600);
          c = [30 - 15 * d, 80 - 40 * d, 150 - 50 * d];
        } else if (f & CELL_LAKE) {
          const lake = net.lakes[net.lakeIndex[idx] as number];
          const salty = lake && (lake.flags & LAKE_SALTY) !== 0;
          const closed = lake && (lake.flags & LAKE_CLOSED) !== 0;
          c = salty ? [232, 222, 214] : closed ? [70, 150, 190] : [60, 130, 200];
        }
      }
      for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) put(i * px + x, j * px + y, c);
    }
  }

  // Channels: a line from each cell centre to its downstream centre, thickness by discharge
  // relative to the largest in the province.
  let qMax = 0;
  let qMin = Number.POSITIVE_INFINITY;
  const n = net.nx * net.ny;
  for (let k = 0; k < n; k++) {
    if ((net.flags[k] as number) & (CELL_RIVER | CELL_STREAM)) {
      const qk = net.dischargeM3s[k] as number;
      if (Number.isFinite(qk) && qk > 0) {
        qMax = Math.max(qMax, qk);
        qMin = Math.min(qMin, qk);
      }
    }
  }
  const safeQMin = Number.isFinite(qMin) && qMin > 0 ? qMin : 1;
  const rawSpan = dlog(qMax / safeQMin + 1);
  const logSpan = Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : 1;
  for (let j = 0; j < net.ny; j++) {
    for (let i = 0; i < net.nx; i++) {
      const idx = j * net.nx + i;
      const f = net.flags[idx] as number;
      if ((f & (CELL_RIVER | CELL_STREAM)) === 0) continue;
      const code = net.down[idx] as number;
      const rawQ = net.dischargeM3s[idx] as number;
      const q = Number.isFinite(rawQ) && rawQ > 0 ? rawQ : 0;
      const norm = dlog(q / safeQMin + 1) / logSpan;
      const r = Math.max(0.5, px * 0.55 * (norm * norm));
      const colour: Rgb =
        f & CELL_EPHEMERAL
          ? [196, 160, 110]
          : f & CELL_BRAIDED
            ? [90, 210, 230]
            : f & CELL_RIVER
              ? [25, 70, 200]
              : [50, 110, 220];
      const x0 = (i + 0.5) * px;
      const y0 = (j + 0.5) * px;
      const hasDown = Number.isInteger(code) && code >= 0 && code < 8;
      const x1 = hasDown ? (i + 0.5 + (DOWN_DI[code] as number)) * px : x0;
      const y1 = hasDown ? (j + 0.5 + (DOWN_DJ[code] as number)) * px : y0;
      const steps = Math.ceil(dhypot(x1 - x0, y1 - y0)) + 1;
      for (let t = 0; t <= steps; t++) {
        disc(x0 + ((x1 - x0) * t) / steps, y0 + ((y1 - y0) * t) / steps, r, colour);
      }
    }
  }

  if (Number.isFinite(net.cellM) && net.cellM > 0) {
    const toPx = (sRel: number, uRel: number) =>
      [(sRel / net.cellM) * px, (uRel / net.cellM) * px] as const;
    for (const f of net.features) {
      if (!Number.isFinite(f.sRelM) || !Number.isFinite(f.uRelM)) continue;
      const [x, y] = toPx(f.sRelM, f.uRelM);
      const c: Rgb =
        f.kind === FEATURE_KIND.waterfall
          ? [230, 40, 40]
          : f.kind === FEATURE_KIND.rapids
            ? [250, 150, 30]
            : f.kind === FEATURE_KIND.rimCascade
              ? [230, 60, 230]
              : [120, 60, 120];
      disc(x, y, Math.max(2, px * (f.kind >= 3 ? 1.6 : 0.8)), c);
    }
  }
  for (const c of net.crossings) {
    if (!Number.isInteger(c.cell) || c.cell < 0 || c.cell >= n) continue;
    const i = c.cell % net.nx;
    const j = Math.floor(c.cell / net.nx);
    disc(
      (i + 0.5) * px,
      (j + 0.5) * px,
      Math.max(3, px * 1.3),
      c.dir === 0 ? [250, 230, 40] : [250, 120, 200],
    );
  }
  return { width, height, rgba };
}
