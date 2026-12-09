import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { buildStampAtlasTexture } from './atlas.ts';
import {
  MARKING_ATLAS_COLS,
  MARKING_ATLAS_ROWS,
  MARKING_ATLAS_SIZE,
  MARKING_STAMP_COUNT,
} from './types.ts';

function fnv1a(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i] ?? 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

describe('procedural stamp atlas (#172)', () => {
  it('builds a deterministic 512x512 r8unorm atlas (256 KB) within budget', async () => {
    const a = buildStampAtlasTexture(MARKING_ATLAS_SIZE);
    const b = buildStampAtlasTexture(MARKING_ATLAS_SIZE);
    const m = await measureBudget(() => buildStampAtlasTexture(MARKING_ATLAS_SIZE));

    // Real budget: < 4 ms one-time init(); fail at 10x (AGENTS.md rule 9), corrected for a
    // busy runner. A single cold run on a shared CI runner took 70 to 120 ms (#1033, #1035).
    console.log(
      `[world-markings] 512x512 stamp atlas build: best=${m.ms.toFixed(2)} ms, ${m.normalisedMs.toFixed(2)} ms after runner factor ${m.runnerFactor.toFixed(2)} (budget 4 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(40);

    expect(a.width).toBe(512);
    expect(a.height).toBe(512);
    expect(a.data.byteLength).toBe(262_144);
    expect(fnv1a(a.data)).toBe(fnv1a(b.data));
  });

  it('produces 16 distinct non-empty motifs bounded strictly inside their tile margins', () => {
    const atlas = buildStampAtlasTexture(MARKING_ATLAS_SIZE);
    const cell = atlas.width / MARKING_ATLAS_COLS;
    const tileHashes = new Set<number>();

    for (let row = 0; row < MARKING_ATLAS_ROWS; row++) {
      for (let col = 0; col < MARKING_ATLAS_COLS; col++) {
        const baseX = col * cell;
        const baseY = row * cell;
        let lit = 0;
        let borderMax = 0;
        const tileBuf = new Uint8Array(cell * cell);

        for (let py = 0; py < cell; py++) {
          for (let px = 0; px < cell; px++) {
            const v = atlas.data[(baseY + py) * atlas.width + (baseX + px)] ?? 0;
            tileBuf[py * cell + px] = v;
            if (v > 32) lit++;
            if (px < 2 || px >= cell - 2 || py < 2 || py >= cell - 2) {
              if (v > borderMax) borderMax = v;
            }
          }
        }

        const coverage = lit / (cell * cell);
        expect(coverage).toBeGreaterThan(0.03);
        expect(coverage).toBeLessThan(0.85);
        expect(borderMax).toBe(0);
        tileHashes.add(fnv1a(tileBuf));
      }
    }

    expect(tileHashes.size).toBe(MARKING_STAMP_COUNT);
  });
});
