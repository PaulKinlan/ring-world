// Before/after pictures of the overview with inland water (only when OVERVIEW_PNG_DIR is set).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateWaterNetwork } from '../water/network/network.ts';
import {
  addNetworkToOverview,
  applyInlandWater,
  createOverviewInlandWater,
  overviewProvinceOrder,
} from './inland-water.ts';
import { generateOverview, overviewSize } from './overview.ts';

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

const dir = process.env.OVERVIEW_PNG_DIR;

describe.skipIf(!dir)('overview inland water pictures', () => {
  it('writes the arch before and after, water drawn opaque blue', () => {
    const ctx = ringContext(ringSpecFromName('amber-reach', presets.bishop).spec);
    const [width, height] = overviewSize(ctx.spec);
    const data = generateOverview(ctx, width, height);
    const before = data.albedo.slice();
    const w = createOverviewInlandWater(ctx, width, height);
    for (const id of overviewProvinceOrder(ctx, 0))
      addNetworkToOverview(ctx, w, generateWaterNetwork(ctx, id));
    applyInlandWater(w, data);
    // A quarter of the ring, each texel 2 x 6 px, before above after.
    const cols = width >> 2;
    const sx = 2;
    const sy = 6;
    const outW = cols * sx;
    const outH = height * sy * 2 + 8;
    const rgba = new Uint8Array(outW * outH * 4);
    const put = (src: Uint8Array, top: number) => {
      for (let y = 0; y < height * sy; y++) {
        for (let x = 0; x < outW; x++) {
          const t = (Math.floor(y / sy) * width + Math.floor(x / sx)) * 4;
          const o = ((top + y) * outW + x) * 4;
          const water = src[t + 3] === 255;
          rgba[o] = water ? 40 : (src[t] as number);
          rgba[o + 1] = water ? 90 : (src[t + 1] as number);
          rgba[o + 2] = water ? 170 : (src[t + 2] as number);
          rgba[o + 3] = 255;
        }
      }
    };
    put(before, 0);
    put(data.albedo, height * sy + 8);
    mkdirSync(dir as string, { recursive: true });
    writeFileSync(join(dir as string, 'overview-inland-water-bishop.png'), png(outW, outH, rgba));
    expect(rgba.length).toBeGreaterThan(0);
  });
});
