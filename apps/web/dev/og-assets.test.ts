// Validates committed 1200x630 Open Graph / Twitter Card social preview JPEGs in
// apps/web/public/og/ (Refs #4823): presence, valid JPEG SOF dimensions, and compact size.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const OG_DIR = resolve(THIS_DIR, '../public/og');

const REQUIRED_OG_FILES = [
  'home.jpg',
  'world-small.jpg',
  'world-tuned.jpg',
  'world-bishop.jpg',
  'world-orbital.jpg',
  'world-great.jpg',
  'world-island-three.jpg',
  'world-island-three-banded.jpg',
  'world-topopolis.jpg',
  'world-dusk.jpg',
] as const;

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('Invalid JPEG SOI header');
  }
  let i = 2;
  while (i + 3 < bytes.length) {
    while (i < bytes.length && bytes[i] === 0xff) i += 1;
    if (i >= bytes.length) break;
    const marker = bytes[i] as number;
    i += 1;
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      continue;
    }
    if (i + 1 >= bytes.length) break;
    const segLen = ((bytes[i] as number) << 8) | (bytes[i + 1] as number);
    if (segLen < 2 || i + segLen > bytes.length) break;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = ((bytes[i + 3] as number) << 8) | (bytes[i + 4] as number);
      const width = ((bytes[i + 5] as number) << 8) | (bytes[i + 6] as number);
      return { width, height };
    }
    i += segLen;
  }
  throw new Error('Missing JPEG SOF marker');
}

describe('social OG preview cards (apps/web/public/og, #4823)', () => {
  it('ships all 10 valid 1200x630 JPEG cards within crawler-friendly byte budgets', () => {
    for (const file of REQUIRED_OG_FILES) {
      const bytes = readFileSync(resolve(OG_DIR, file));
      expect(bytes[0], `${file} SOI[0]`).toBe(0xff);
      expect(bytes[1], `${file} SOI[1]`).toBe(0xd8);
      expect(bytes[bytes.length - 2], `${file} EOI[0]`).toBe(0xff);
      expect(bytes[bytes.length - 1], `${file} EOI[1]`).toBe(0xd9);
      const dims = parseJpegDimensions(bytes);
      expect(dims, `${file} dimensions`).toEqual({ width: 1200, height: 630 });
      expect(bytes.length, `${file} >= 20 kB`).toBeGreaterThanOrEqual(20_000);
      expect(bytes.length, `${file} <= 250 kB`).toBeLessThanOrEqual(250_000);
    }
  });
});
