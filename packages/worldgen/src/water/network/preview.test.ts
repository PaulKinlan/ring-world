// Writes PNG pictures of a few province networks for review by eye, when asked:
//   WATER_PNG_DIR=/some/dir pnpm vitest run --project node src/water/network/preview.test.ts
// Without the variable it only checks that a picture can be drawn.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateWaterNetwork } from './network.ts';
import { renderNetwork } from './preview.ts';
import { provinceIdAt } from './province.ts';
import {
  CELL_IN,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  type WaterNetwork,
} from './tree.ts';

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

/** How much there is to look at: channels, lakes and features. */
function interest(net: WaterNetwork): number {
  let k = 0;
  let land = 0;
  let cells = 0;
  for (const f of net.flags) {
    if (f & CELL_IN) cells++;
    if (f & CELL_IN && !(f & CELL_SEA)) land++;
    if (f & (CELL_RIVER | CELL_STREAM | CELL_LAKE)) k++;
  }
  if (land < 0.7 * cells) return -1;
  return k + 20 * net.features.length + 50 * net.crossings.length;
}

/** The most interesting of a spread of land provinces of the named ring. */
export function showcaseProvince(ringName: string, preset: string): WaterNetwork {
  const { spec } = ringSpecFromName(ringName, presets[preset]);
  const ctx = ringContext(spec);
  let best: WaterNetwork | null = null;
  for (let k = 0; k < 16; k++) {
    const ts0 = Math.floor((ctx.tilesAround0 * k) / 16);
    for (const uf of [-0.7, -0.3, 0, 0.3, 0.7]) {
      const id = provinceIdAt(ctx, ts0, 0, ctx.halfWidthM * uf);
      const net = generateWaterNetwork(ctx, id);
      if (!best || interest(net) > interest(best)) best = net;
    }
  }
  return best as WaterNetwork;
}

describe('water network preview', () => {
  it('draws a province', () => {
    const net = showcaseProvince('preview-small', 'small');
    const pic = renderNetwork(net, 300);
    expect(pic.rgba.length).toBe(pic.width * pic.height * 4);
    const dir = process.env.WATER_PNG_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    for (const preset of ['great', 'orbital', 'small', 'bishop', 'tuned']) {
      const n = showcaseProvince(`preview-${preset}`, preset);
      const p = renderNetwork(n);
      writeFileSync(join(dir, `water-network-${preset}.png`), png(p.width, p.height, p.rgba));
      console.log(
        preset,
        n.provinceId,
        n.cellM,
        n.lakes.length,
        n.features.length,
        n.crossings.length,
      );
    }
  }, 120_000);

  it('guards empty dimensions, non-finite maxSide/cellM, zero discharge, invalid flow codes, and OOB crossings', () => {
    expect(renderNetwork(null as never)).toEqual({ width: 0, height: 0, rgba: new Uint8Array(0) });
    const net = showcaseProvince('preview-guards', 'small');
    expect(renderNetwork({ ...net, nx: 0, ny: 0 })).toEqual({
      width: 0,
      height: 0,
      rgba: new Uint8Array(0),
    });

    const zeroQ = new Float32Array(net.dischargeM3s.length);
    const badGround = Float32Array.from(net.groundM);
    badGround[0] = Number.NaN;
    const badDown = Uint8Array.from(net.down);
    badDown[0] = 255;
    const pic = renderNetwork(
      {
        ...net,
        cellM: 0,
        groundM: badGround,
        dischargeM3s: zeroQ,
        down: badDown,
        crossings: [
          ...net.crossings,
          {
            dir: 0,
            from: 0,
            to: 1,
            cell: net.nx * net.ny + 99,
            sM: 0,
            uM: 0,
            heightM: 10,
            dischargeM3s: 1,
            ephemeral: false,
          },
        ],
      },
      Number.NaN,
    );
    expect(pic.width).toBeGreaterThan(0);
    expect(pic.height).toBeGreaterThan(0);
    expect(pic.rgba.length).toBe(pic.width * pic.height * 4);
  });
});
