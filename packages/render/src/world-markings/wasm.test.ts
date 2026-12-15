import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { buildStampAtlasTexture, buildStampAtlasTextureTs } from './atlas.ts';
import { MARKING_ATLAS_COLS, MARKING_ATLAS_ROWS, MARKING_ATLAS_SIZE } from './types.ts';
import {
  disposeWorldMarkingsWasmInstance,
  getWorldMarkingsWasmBytes,
  resetWorldMarkingsWasmCacheForTests,
  tryBakeStampAtlasWasm,
} from './wasm.ts';

describe('world-markings WASM stamp atlas kernel', () => {
  it('stays strictly within 4,096 bytes with zero imports for synchronous compilation', () => {
    const bytes = getWorldMarkingsWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    expect(WebAssembly.validate(copy)).toBe(true);

    const mod = new WebAssembly.Module(copy);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((entry) => entry.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('bakeStampAtlas');
  });

  it('matches pure TypeScript atlas output across all 16 motifs within <= 1 LSB', () => {
    for (const size of [MARKING_ATLAS_SIZE, 1024, 256, 128, 100, 64]) {
      const wasmData = tryBakeStampAtlasWasm(size);
      expect(wasmData).not.toBeNull();
      if (!wasmData) continue;
      const ts = buildStampAtlasTextureTs(size);
      expect(wasmData.length).toBe(ts.data.length);

      let maxDiff = 0;
      for (let i = 0; i < ts.data.length; i++) {
        const diff = Math.abs((wasmData[i] ?? 0) - (ts.data[i] ?? 0));
        if (diff > maxDiff) maxDiff = diff;
      }
      expect(maxDiff).toBeLessThanOrEqual(1);

      const cell = size / MARKING_ATLAS_COLS;
      const borderWidth = Math.max(1, Math.floor(cell * 0.03));
      for (let row = 0; row < MARKING_ATLAS_ROWS; row++) {
        for (let col = 0; col < MARKING_ATLAS_COLS; col++) {
          let wasmInk = 0;
          let tsInk = 0;
          let borderMax = 0;
          for (let py = 0; py < cell; py++) {
            const rowOff = (row * cell + py) * size + col * cell;
            for (let px = 0; px < cell; px++) {
              const wVal = wasmData[rowOff + px] ?? 0;
              const tVal = ts.data[rowOff + px] ?? 0;
              if (wVal > 0) wasmInk++;
              if (tVal > 0) tsInk++;
              if (
                px < borderWidth ||
                py < borderWidth ||
                px >= cell - borderWidth ||
                py >= cell - borderWidth
              ) {
                if (wVal > borderMax) borderMax = wVal;
              }
            }
          }
          expect(wasmInk).toBeGreaterThan(0);
          expect(Math.abs(wasmInk - tsInk)).toBeLessThanOrEqual(cell);
          expect(borderMax).toBe(0);
        }
      }
    }
  });

  it('returns an independent buffer copy and rejects invalid atlas dimensions', () => {
    expect(tryBakeStampAtlasWasm(60)).toBeNull();
    expect(tryBakeStampAtlasWasm(513)).toBeNull();
    expect(tryBakeStampAtlasWasm(2048)).toBeNull();

    const first = buildStampAtlasTexture(256);
    const saved0 = first.data[0] ?? 0;
    first.data[0] = saved0 ^ 0xff;
    const second = buildStampAtlasTexture(256);
    expect(second.data[0]).toBe(saved0);
  });

  it('falls back cleanly to pure TS when synchronous WebAssembly.Module fails (workerd)', () => {
    const spy = vi.spyOn(WebAssembly, 'Module').mockImplementation((() => {
      throw new Error('CompileError: WebAssembly.Module() disallowed on workerd');
    }) as unknown as typeof WebAssembly.Module);
    try {
      resetWorldMarkingsWasmCacheForTests();
      expect(tryBakeStampAtlasWasm(MARKING_ATLAS_SIZE)).toBeNull();

      const fallback = buildStampAtlasTexture(MARKING_ATLAS_SIZE);
      const ref = buildStampAtlasTextureTs(MARKING_ATLAS_SIZE);
      expect(fallback.width).toBe(MARKING_ATLAS_SIZE);
      expect(fallback.height).toBe(MARKING_ATLAS_SIZE);
      expect(fallback.data).toEqual(ref.data);
    } finally {
      spy.mockRestore();
      resetWorldMarkingsWasmCacheForTests();
    }
  });

  it('bakes 512x512 stamp atlas within Rule-9 normalised CPU budget via measureBudget', async () => {
    // Real budget <= 4 ms on local Metal/Node; 10x shared-CI cap = 40 ms (AGENTS.md rule 9).
    const m = await measureBudget(() => buildStampAtlasTexture(MARKING_ATLAS_SIZE), {
      rounds: 5,
      warmups: 1,
      pauseMs: 5,
    });
    expect(m.normalisedMs).toBeLessThan(40);
  });

  it('bounds WASM memory to 6 pages and matches bit-for-bit after dispose/re-instantiation', () => {
    const bytes = getWorldMarkingsWasmBytes();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const inst = new WebAssembly.Instance(new WebAssembly.Module(copy));
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(6 * 65536);
    expect(() => mem.grow(1)).toThrow(RangeError);

    const a = tryBakeStampAtlasWasm(256);
    expect(a).not.toBeNull();
    disposeWorldMarkingsWasmInstance();
    const b = tryBakeStampAtlasWasm(256);
    expect(b).toEqual(a);
  });
});
