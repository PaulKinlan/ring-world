import { parseAddress } from '@arcward/address';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { buildPhotoPostcardCaption } from '../photo-mode/postcard.ts';
import { placeFromAddress } from '../world.ts';
import {
  embedPostcardPngMetadata,
  type PostcardPngMetadata,
  readPostcardPngMetadata,
} from './png-meta.ts';

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i] ?? 0;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Builds a minimal valid 1×1 transparent RGBA PNG for chunk codec unit tests. */
function makeMinimalPng(): Uint8Array {
  const ihdrData = new Uint8Array([
    0,
    0,
    0,
    1, // width = 1
    0,
    0,
    0,
    1, // height = 1
    8, // bit depth
    6, // RGBA
    0,
    0,
    0, // compression, filter, interlace
  ]);
  const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
  };
  // Pre-compressed zlib stream for a single 1×1 transparent pixel row [0, 0, 0, 0, 0].
  const idatData = new Uint8Array([0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x06, 0x00, 0x01]);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = makeChunk('IHDR', ihdrData);
  const idat = makeChunk('IDAT', idatData);
  const iend = makeChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let off = 0;
  for (const part of [sig, ihdr, idat, iend]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

describe('postcard PNG tEXt metadata codec (#175)', () => {
  it('round-trips Arcward-URL, Source, Software, Title, and Description before IEND with valid CRCs', () => {
    const png = makeMinimalPng();
    const meta: PostcardPngMetadata = {
      url: 'https://arcward.app/r/amber-hollow/basne-gen?t=0.51',
      source: 'https://arcward.app/r/amber-hollow/basne-gen?t=0.51',
      software: 'Arcward',
      title: 'amber-hollow',
      description: 'Great Ring · basne-gen · 12:14',
    };

    const embedded = embedPostcardPngMetadata(png, meta);
    expect(embedded.length).toBeGreaterThan(png.length);

    // Final 12 bytes must remain a valid IEND chunk.
    const iendOffset = embedded.length - 12;
    const view = new DataView(embedded.buffer, embedded.byteOffset, embedded.byteLength);
    expect(view.getUint32(iendOffset, false)).toBe(0);
    expect(String.fromCharCode(...embedded.subarray(iendOffset + 4, iendOffset + 8))).toBe('IEND');
    expect(view.getUint32(iendOffset + 8, false)).toBe(
      crc32(embedded.subarray(iendOffset + 4, iendOffset + 8)),
    );

    // Verify every chunk CRC across the whole stream.
    let cursor = 8;
    const types: string[] = [];
    while (cursor < embedded.length) {
      const len = view.getUint32(cursor, false);
      const type = String.fromCharCode(...embedded.subarray(cursor + 4, cursor + 8));
      types.push(type);
      const actualCrc = view.getUint32(cursor + 8 + len, false);
      const expectedCrc = crc32(embedded.subarray(cursor + 4, cursor + 8 + len));
      expect(actualCrc).toBe(expectedCrc);
      cursor += 12 + len;
    }
    expect(cursor).toBe(embedded.length);
    expect(types[0]).toBe('IHDR');
    expect(types[types.length - 1]).toBe('IEND');
    expect(types).toContain('tEXt');

    const decoded = readPostcardPngMetadata(embedded);
    expect(decoded).toEqual({
      url: meta.url,
      source: meta.source,
      software: 'Arcward',
      title: 'amber-hollow',
      description: 'Great Ring ? basne-gen ? 12:14'.replace(/\?/g, String.fromCharCode(0xb7)),
    });
  });

  it('strips duplicate Arcward tEXt keys cleanly when re-embedding metadata', () => {
    const first = embedPostcardPngMetadata(makeMinimalPng(), {
      url: 'https://arcward.app/r/first-ring',
      title: 'first-ring',
    });
    const second = embedPostcardPngMetadata(first, {
      url: 'https://arcward.app/r/second-ring',
    });
    const decoded = readPostcardPngMetadata(second);
    expect(decoded?.url).toBe('https://arcward.app/r/second-ring');
    expect(decoded?.source).toBe('https://arcward.app/r/second-ring');
    expect(decoded?.title).toBeUndefined();
  });

  it('sanitizes control characters and non-Latin-1 code points safely', () => {
    const embedded = embedPostcardPngMetadata(makeMinimalPng(), {
      url: 'https://arcward.app/r/amber-hollow\u0000?t=0.5',
      description: 'Sky — Noon 🚀',
    });
    const decoded = readPostcardPngMetadata(embedded);
    expect(decoded?.url).toBe('https://arcward.app/r/amber-hollow?t=0.5');
    expect(decoded?.description).toBeDefined();
    expect(decoded?.description).not.toContain('\u0000');
  });

  it('returns null on invalid, truncated, or non-PNG input without throwing', () => {
    expect(readPostcardPngMetadata(new Uint8Array(0))).toBeNull();
    expect(readPostcardPngMetadata(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    const truncated = embedPostcardPngMetadata(makeMinimalPng(), {
      url: 'https://arcward.app/r/amber-hollow',
    }).subarray(0, 30);
    expect(readPostcardPngMetadata(truncated)).toBeNull();

    expect(() =>
      embedPostcardPngMetadata(new Uint8Array([1, 2, 3]), {
        url: 'https://arcward.app/r/amber-hollow',
      }),
    ).toThrow(RangeError);

    // Reject non-zero-length IEND chunks and non-Uint8Array / nullish metadata inputs.
    const png = makeMinimalPng();
    const badIend = new Uint8Array(png.length + 1);
    badIend.set(png.subarray(0, png.length - 12), 0);
    const dv = new DataView(badIend.buffer);
    const iendPos = png.length - 12;
    dv.setUint32(iendPos, 1, false);
    badIend[iendPos + 4] = 0x49;
    badIend[iendPos + 5] = 0x45;
    badIend[iendPos + 6] = 0x4e;
    badIend[iendPos + 7] = 0x44;
    badIend[iendPos + 8] = 0xaa;
    dv.setUint32(iendPos + 9, crc32(badIend.subarray(iendPos + 4, iendPos + 9)), false);
    expect(() =>
      embedPostcardPngMetadata(badIend, { url: 'https://arcward.app/r/amber-hollow' }),
    ).toThrow(RangeError);
    expect(readPostcardPngMetadata(badIend)).toBeNull();
    expect(readPostcardPngMetadata(null as unknown as Uint8Array)).toBeNull();
    expect(() => embedPostcardPngMetadata(png, null as unknown as PostcardPngMetadata)).toThrow(
      RangeError,
    );
  });

  it('documents PNG Arcward-URL quantization drift vs full-precision viewpoint alignment (#5984)', () => {
    const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small' });
    const exactPos = { ts0: 2, s: 137.438, u: 42.371, h: 184.62 };
    const exactLook: [number, number] = [1.23456, -0.21789];
    const caption = buildPhotoPostcardCaption({
      spec,
      baseAddress: { ring: spec.name, overrides: {}, flags: ['photo-mode'] },
      pos: exactPos,
      look: exactLook,
      timeS: 420,
      origin: 'https://arcward.app',
    });

    const embedded = embedPostcardPngMetadata(makeMinimalPng(), {
      url: caption.fullUrl,
      source: caption.fullUrl,
      title: caption.title,
      description: caption.subtitle,
    });
    const decoded = readPostcardPngMetadata(embedded);
    expect(decoded).not.toBeNull();
    const parsedUrl = new URL(decoded?.url ?? '');
    const addr = parseAddress(`${parsedUrl.pathname}${parsedUrl.search}`);
    expect('error' in addr).toBe(false);
    if ('error' in addr) throw new Error(addr.error);
    const reconstructed = placeFromAddress(spec, addr);
    expect(reconstructed).not.toBeNull();
    if (!reconstructed) throw new Error('expected reconstructed place');

    // `formatAddress` quantizes x/y to 1e-3 km (1 m) and look to 0.1 deg, and omits altitude (`altM`) & FOV/aspect.
    const ds = Math.abs(reconstructed.pos.s - exactPos.s);
    const du = Math.abs(reconstructed.pos.u - exactPos.u);
    const posDriftM = Math.hypot(ds, du);
    const yawDriftDeg = Math.abs((reconstructed.look[0] - exactLook[0]) * (180 / Math.PI));
    expect(posDriftM).toBeGreaterThan(0.2);
    expect(yawDriftDeg).toBeGreaterThan(0.01);
    expect(reconstructed.altM).toBeUndefined();
  });
});
