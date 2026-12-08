// Before-and-after pictures of the same three places, for review by eye (definition of done):
//   CARVE_PNG_DIR=/some/dir pnpm vitest run --project node src/water/carve/picture.test.ts
// Left: the uncarved ground. Right: carved, with water drawn where waterAt finds it.
// Without the variable it only draws a small picture.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { floorMod, WATER_KIND_IDS } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { evalBaseHeightNormalised, groundAndWaterAt } from '../../terrain/layers.ts';
import { provinceIdAt } from '../network/province.ts';
import {
  type ProvinceCarve,
  provinceCarve,
  SEG_DRY,
  SEG_FADE_IN,
  SEG_FADE_OUT,
} from './prepare.ts';
import { emptyWaterInfo } from './valley.ts';

function png(width: number, height: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(
      raw,
      y * (width * 4 + 1) + 1,
    );
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const WATER_RGB: Record<number, [number, number, number]> = {
  [WATER_KIND_IDS.sea]: [40, 80, 140],
  [WATER_KIND_IDS.lake]: [50, 110, 160],
  [WATER_KIND_IDS.river]: [40, 120, 190],
  [WATER_KIND_IDS.stream]: [90, 160, 210],
};

/** Hillshaded ground (left) and carved ground with water (right), `side` px each. */
function picture(
  ctx: RingContext,
  sMid: number,
  uMid: number,
  spanM: number,
  side: number,
): { width: number; height: number; rgba: Uint8Array } {
  const C = ctx.spec.circumferenceM;
  const step = spanM / side;
  const n = side + 1;
  const before = new Float64Array(n * n);
  const after = new Float64Array(n * n);
  const kind = new Uint8Array(n * n);
  const info = emptyWaterInfo();
  for (let y = 0; y < n; y++) {
    const u = uMid + (side / 2 - y) * step;
    for (let x = 0; x < n; x++) {
      const sAbs = floorMod(sMid + (x - side / 2) * step, C);
      const ts0 = Math.floor(sAbs / 64);
      const s = sAbs - ts0 * 64;
      before[y * n + x] = evalBaseHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES);
      after[y * n + x] = groundAndWaterAt(ctx, ts0, s, u, info);
      kind[y * n + x] = info.kind;
    }
  }
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const h of before) {
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  const width = side * 2 + 4;
  const rgba = new Uint8Array(width * side * 4).fill(255);
  const draw = (hs: Float64Array, ox: number, withWater: boolean) => {
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const i = y * n + x;
        const h = hs[i] as number;
        const dx = ((hs[i + 1] as number) - h) / step;
        const dy = ((hs[i + n] as number) - h) / step;
        const shade = Math.max(0.25, Math.min(1.2, 0.85 - 0.9 * dx + 0.9 * dy));
        const t = hi > lo ? (h - lo) / (hi - lo) : 0.5;
        let r = (90 + 110 * t) * shade;
        let g = (120 + 80 * t) * shade;
        let b = (70 + 70 * t) * shade;
        const k = kind[i] as number;
        if (withWater && k !== 0) [r, g, b] = WATER_RGB[k] ?? [255, 0, 255];
        else if (!withWater && h < ctx.waterLevelM)
          [r, g, b] = WATER_RGB[WATER_KIND_IDS.sea] ?? [0, 0, 0];
        const o = (y * width + ox + x) * 4;
        rgba[o] = Math.max(0, Math.min(255, r));
        rgba[o + 1] = Math.max(0, Math.min(255, g));
        rgba[o + 2] = Math.max(0, Math.min(255, b));
        rgba[o + 3] = 255;
      }
    }
  };
  draw(before, 0, false);
  draw(after, side + 4, true);
  return { width, height: side, rgba };
}

function centre(ctx: RingContext, p: ProvinceCarve, rs: number, ru: number): [number, number] {
  return [floorMod(p.originS + rs, ctx.spec.circumferenceM), p.originU + ru];
}

/** Three places: the widest river reach, a lake shore, and a river junction. */
function places(): { name: string; ctx: RingContext; s: number; u: number; span: number }[] {
  const out: { name: string; ctx: RingContext; s: number; u: number; span: number }[] = [];
  const pick = (ringName: string, preset: string) => {
    const ctx = ringContext(ringSpecFromName(ringName, presets[preset]).spec);
    const id = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
    return { ctx, p: provinceCarve(ctx, id) };
  };
  {
    const { ctx, p } = pick('amber-reach', 'small');
    let k = 0;
    for (let i = 0; i < p.count; i++) {
      if (((p.flags[i] as number) & (SEG_FADE_IN | SEG_FADE_OUT)) !== 0) continue;
      if ((p.ha[i] as number) > (p.ha[k] as number)) k = i;
    }
    const [s, u] = centre(
      ctx,
      p,
      ((p.ax[k] as number) + (p.bx[k] as number)) / 2,
      ((p.ay[k] as number) + (p.by[k] as number)) / 2,
    );
    out.push({ name: 'small-amber-reach-river', ctx, s, u, span: 1600 });
  }
  {
    const { ctx, p } = pick('tidewater', 'small');
    let best = -1;
    for (let c = 0; c < p.nx * p.ny && best < 0; c++) {
      if (p.lakeIndex[c] === 0xffff) continue;
      if (p.lakeIndex[c + 1] === 0xffff) best = c;
    }
    const [s, u] = centre(
      ctx,
      p,
      ((best % p.nx) + 1) * p.cellM,
      (Math.floor(best / p.nx) + 0.5) * p.cellM,
    );
    out.push({ name: 'small-tidewater-lake-shore', ctx, s, u, span: 3000 });
  }
  {
    const { ctx, p } = pick('lantern-hollow', 'bishop');
    const ends = new Map<string, number>();
    let at = -1;
    for (let i = 0; i < p.count && at < 0; i++) {
      if (((p.flags[i] as number) & (SEG_FADE_IN | SEG_FADE_OUT | SEG_DRY)) !== 0) continue;
      const key = `${p.bx[i]},${p.by[i]}`;
      const c = (ends.get(key) ?? 0) + 1;
      ends.set(key, c);
      if (c === 2) at = i;
    }
    const k = Math.max(0, at);
    const [s, u] = centre(ctx, p, p.bx[k] as number, p.by[k] as number);
    out.push({ name: 'bishop-lantern-hollow-junction', ctx, s, u, span: 900 });
  }
  return out;
}

describe('carve pictures', () => {
  it('draws the same three places before and after carving', () => {
    const dir = process.env.CARVE_PNG_DIR;
    const side = dir ? 480 : 24;
    for (const pl of places()) {
      const pic = picture(pl.ctx, pl.s, pl.u, pl.span, side);
      expect(pic.rgba.length).toBe(pic.width * pic.height * 4);
      if (dir) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${pl.name}.png`), png(pic.width, pic.height, pic.rgba));
      }
    }
  }, 120_000);
});
