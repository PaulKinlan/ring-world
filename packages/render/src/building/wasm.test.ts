import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  buildBuildingBatchFromItems,
  createBuildingPackScratch,
  generateProceduralSettlementBatch,
  packBuildingBatchInto,
} from './batch.ts';
import { buildAllBuildingMeshes } from './meshes.ts';
import {
  BUILDING_INSTANCE_FLOATS,
  BUILDING_VERTEX_FLOATS,
  type BuildingRenderBatch,
  MAX_VISIBLE_BUILDINGS,
} from './types.ts';
import { BUILDING_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  BUILDING_WASM_MEMORY_PAGES,
  disposeBuildingWasmInstance,
  getBuildingWasmBytes,
  getBuildingWasmMemoryBytesForTest,
  isBuildingWasmActive,
  setBuildingWasmDisabled,
} from './wasm.ts';

const dir = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(dir, 'wasm');

function hasWat2Wasm(): boolean {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      // Try next candidate.
    }
  }
  return false;
}

describe('render/building WAT/WASM batch packer & mesh builder', () => {
  afterEach(() => {
    setBuildingWasmDisabled(false);
  });

  it('compiles synchronously <= 4,096 B with zero imports and matches .wasm on disk', () => {
    const bytes = getBuildingWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(bytes[0]).toBe(0x00);
    expect(bytes[1]).toBe(0x61);
    expect(bytes[2]).toBe(0x73);
    expect(bytes[3]).toBe(0x6d);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    const onDisk = readFileSync(join(wasmDir, 'building-kernel.wasm'));
    const b64Bytes = Buffer.from(BUILDING_KERNEL_WASM_B64, 'base64');
    expect(Buffer.compare(b64Bytes, onDisk)).toBe(0);
    expect(Buffer.compare(Buffer.from(bytes), onDisk)).toBe(0);
    expect(isBuildingWasmActive()).toBe(true);

    if (hasWat2Wasm()) {
      execFileSync('node', [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it.each(['WASM', 'TS'])('%s normals point away from each prism interior', (backend) => {
    setBuildingWasmDisabled(backend === 'TS');
    expect(isBuildingWasmActive()).toBe(backend === 'WASM');
    const { vertices: v } = buildAllBuildingMeshes();
    const stride = BUILDING_VERTEX_FLOATS;
    const prism = 6 * 4 * stride;
    expect(v.length % prism).toBe(0);
    for (let base = 0; base < v.length; base += prism) {
      // The mean of the eight corners on the two caps lies inside even tapered prisms.
      const center = [0, 1, 2].map((axis) => {
        let sum = 0;
        for (let i = 0; i < 8; i++) sum += v[base + i * stride + axis] ?? NaN;
        return sum / 8;
      });
      for (let i = base; i < base + prism; i += stride) {
        const dot = center.reduce(
          (sum, c, axis) => sum + ((v[i + axis] ?? NaN) - c) * (v[i + 4 + axis] ?? NaN),
          0,
        );
        expect(dot).toBeGreaterThan(0);
      }
    }
  });

  it.each([true, false])(
    'packs all kind buckets and three distinct finishes (scalar=%s)',
    (scalar) => {
      setBuildingWasmDisabled(scalar);
      const n = 60;
      const batch = {
        ringKey: 'finishes',
        count: n,
        s: new Float64Array(n),
        u: new Float64Array(n),
        h: new Float32Array(n),
        yawRad: new Float32Array(n),
        partKindId: Uint8Array.from({ length: n }, (_, i) => i % 20),
        mat: Uint8Array.from({ length: n }, (_, i) => Math.floor(i / 20)),
      };
      const scratch = createBuildingPackScratch(n);
      expect(packBuildingBatchInto(batch, { ts0: 0, s: 0, u: 0, h: 0 }, 10000, scratch)).toBe(n);
      expect(Array.from(scratch.partCounts)).toEqual(Array(20).fill(3));
      const packed = scratch.instanceData;
      for (let i = 0; i < 20; i++) {
        const off = i * 3 * BUILDING_INSTANCE_FLOATS;
        expect(packed[off + 12]).toBe(i);
        expect(packed[off + 16 + 9]).toBeGreaterThan(packed[off + 16 + 8] ?? 0);
        expect(packed[off + 32 + 8]).toBeGreaterThan(packed[off + 32 + 9] ?? 0);
      }
    },
  );

  it('matches scalar TS buildAllBuildingMeshes across all parts within <= 1e-5', () => {
    setBuildingWasmDisabled(false);
    const wasmBuilt = buildAllBuildingMeshes();

    setBuildingWasmDisabled(true);
    const tsBuilt = buildAllBuildingMeshes();

    expect(wasmBuilt.ranges).toEqual(tsBuilt.ranges);
    expect(Array.from(wasmBuilt.indices)).toEqual(Array.from(tsBuilt.indices));
    expect(wasmBuilt.vertices.length).toBe(tsBuilt.vertices.length);
    for (let i = 0; i < wasmBuilt.vertices.length; i++) {
      expect(Math.abs((wasmBuilt.vertices[i] ?? 0) - (tsBuilt.vertices[i] ?? 0))).toBeLessThan(
        1e-5,
      );
    }
  });

  it('matches scalar TS packBuildingBatchInto across ring presets, seam wrap, sim SoA, NaN/Inf, and cap', () => {
    const presetKeys: Array<keyof typeof presets> = [
      'bishop',
      'small',
      'tuned',
      'orbital',
      'great',
    ];
    const scratchW = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);
    const scratchT = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);

    for (const pk of presetKeys) {
      const ring = ringSpecFromName(`bld-wasm-${pk}`, presets[pk]).spec;
      const cam = { ts0: 2, s: 14, u: -5, h: 3.5 };
      const batch = generateProceduralSettlementBatch(ring, `rk-${pk}`, cam, 600, 520);

      setBuildingWasmDisabled(false);
      const visW = packBuildingBatchInto(batch, cam, ring.circumferenceM, scratchW);

      setBuildingWasmDisabled(true);
      const visT = packBuildingBatchInto(batch, cam, ring.circumferenceM, scratchT);

      expect(visW).toBe(visT);
      expect(Array.from(scratchW.partCounts)).toEqual(Array.from(scratchT.partCounts));
      expect(Array.from(scratchW.partOffsets)).toEqual(Array.from(scratchT.partOffsets));
      const nFloats = visW * BUILDING_INSTANCE_FLOATS;
      for (let i = 0; i < nFloats; i++) {
        expect(
          Math.abs((scratchW.instanceData[i] ?? 0) - (scratchT.instanceData[i] ?? 0)),
        ).toBeLessThan(1e-5);
      }
    }

    // Complex edge cases: Great Ring seam, Uint16Array partKindId, Float32Array s, NaNs/Inf, enclosed, patina, seed, provinceTint
    const greatRing = { ...debugRing(), circumferenceM: 9.6e11, tileCountS: 15_000_000_000 };
    const seamCam = { ts0: 15_000_000_000 - 1, s: 58, u: 0, h: 2 };
    const seamBatch = buildBuildingBatchFromItems('great-seam', [
      {
        kind: 'shelter-beacon',
        ts0: 0,
        s: 4,
        u: -3,
        h: 2,
        yawRad: 0.7,
        pitchRad: -0.1,
        scale: 1.5,
        sheltered: true,
        weathering: 0.8,
        tintRgb: [2.0, -1.0, 0.3],
      },
      {
        kind: 'timber-beam',
        ts0: 0,
        s: Number.NaN,
        u: 0,
        h: 2,
        yawRad: 0,
      },
    ]);
    setBuildingWasmDisabled(false);
    expect(packBuildingBatchInto(seamBatch, seamCam, greatRing.circumferenceM, scratchW)).toBe(1);
    setBuildingWasmDisabled(true);
    expect(packBuildingBatchInto(seamBatch, seamCam, greatRing.circumferenceM, scratchT)).toBe(1);
    for (let i = 0; i < BUILDING_INSTANCE_FLOATS; i++) {
      expect(
        Math.abs((scratchW.instanceData[i] ?? 0) - (scratchT.instanceData[i] ?? 0)),
      ).toBeLessThan(1e-5);
    }

    // Float32 s + Uint16 partKindId + seed + scaleX/Y/Z + NaN yaw/tint + out-of-range kindId + provinceTint + short cap
    const simBatch: BuildingRenderBatch = {
      count: 4,
      ts0: new Int32Array([0, 0, 0, 0]),
      s: new Float32Array([102, 108, 115, 120]),
      u: new Float64Array([1, -2, 3, 4]),
      h: new Float32Array([2, 2, 2, 2]),
      yawRad: new Float32Array([0.5, Number.NaN, 1.2, 0.1]),
      pitchRad: new Float32Array([0.1, Number.POSITIVE_INFINITY, 0, 0]),
      partKindId: new Uint16Array([0, 9, 4, 2]),
      scaleX: new Float32Array([1.2, Number.NaN, 10, 0.01]),
      scaleY: new Float32Array([0.9, 1.1, 1.2, 1.3]),
      scaleZ: new Float32Array([1.4, 1.5, 1.6, 1.7]),
      enclosed: new Uint8Array([0, 2, 1, 0]),
      patina: new Float32Array([0.1, Number.NaN, 2.5, 0.4]),
      seed: new Uint32Array([12, 255, 1024, 9]),
      provinceTint: [0.3, 0.25, 0.2],
    };
    const simCam = { ts0: 0, s: 100, u: 0, h: 2 };
    const capScratchW = createBuildingPackScratch(3);
    const capScratchT = createBuildingPackScratch(3);
    setBuildingWasmDisabled(false);
    expect(packBuildingBatchInto(simBatch, simCam, debugRing().circumferenceM, capScratchW)).toBe(
      3,
    );
    setBuildingWasmDisabled(true);
    expect(packBuildingBatchInto(simBatch, simCam, debugRing().circumferenceM, capScratchT)).toBe(
      3,
    );
    expect(Array.from(capScratchW.partCounts)).toEqual(Array.from(capScratchT.partCounts));
    for (let i = 0; i < 3 * BUILDING_INSTANCE_FLOATS; i++) {
      expect(
        Math.abs((capScratchW.instanceData[i] ?? 0) - (capScratchT.instanceData[i] ?? 0)),
      ).toBeLessThan(1e-5);
    }

    // Zero / degenerate inputs
    const emptyBatch = { ...simBatch, count: 0 };
    setBuildingWasmDisabled(false);
    expect(packBuildingBatchInto(emptyBatch, simCam, 1000, scratchW)).toBe(0);
    expect(Array.from(scratchW.partCounts)).toEqual([0, 0, 0, 0, 0, ...Array(15).fill(0)]);
    expect(
      packBuildingBatchInto(simBatch, { ts0: 0, s: Number.NaN, u: 0, h: 0 }, 1000, scratchW),
    ).toBe(0);
    expect(packBuildingBatchInto(simBatch, simCam, 0, scratchW)).toBe(0);
    expect(packBuildingBatchInto(simBatch, simCam, 1000, scratchW, 0)).toBe(0);

    // Ragged short optional array cleanly delegates to TS fallback without throwing
    const raggedBatch: BuildingRenderBatch = {
      count: 2,
      s: new Float64Array([102, 104]),
      u: new Float64Array([0, 0]),
      h: new Float32Array([2, 2]),
      yawRad: new Float32Array([0, 0]),
      kindId: new Uint8Array([0, 1]),
      tintR: new Float32Array([0.5]),
    };
    setBuildingWasmDisabled(false);
    expect(packBuildingBatchInto(raggedBatch, simCam, debugRing().circumferenceM, scratchW)).toBe(
      2,
    );
    expect(scratchW.instanceData[16 + 8]).toBeCloseTo(0.34, 4);

    // Mixed preview/pulse modes (0=solid, 1=valid ghost, 2=blocked ghost, 3=placed pulse, 9=clamped->0):
    // WASM and TS sort all solids before ghosts and agree bit-exact on counts, offsets & stateMeta.w.
    const previewBatch: BuildingRenderBatch = {
      count: 6,
      ts0: new Int32Array([0, 0, 0, 0, 0, 0]),
      s: new Float64Array([102, 104, 106, 108, 110, 112]),
      u: new Float64Array([0, 1, -1, 2, -2, 0]),
      h: new Float32Array([2, 2, 2, 2, 2, 2]),
      yawRad: new Float32Array([0, 0.2, 0.4, 0.6, 0.8, 1.0]),
      partKindId: new Uint8Array([1, 0, 2, 1, 3, 4]),
      preview: new Uint8Array([1, 0, 2, 3, 9, 1]),
    };
    setBuildingWasmDisabled(false);
    const prevW = packBuildingBatchInto(previewBatch, simCam, debugRing().circumferenceM, scratchW);
    setBuildingWasmDisabled(true);
    const prevT = packBuildingBatchInto(previewBatch, simCam, debugRing().circumferenceM, scratchT);
    expect(prevW).toBe(6);
    expect(prevT).toBe(6);
    expect(Array.from(scratchW.partCounts)).toEqual([1, 1, 0, 1, 0, ...Array(15).fill(0)]);
    expect(Array.from(scratchW.ghostCounts)).toEqual([0, 1, 1, 0, 1, ...Array(15).fill(0)]);
    expect(Array.from(scratchW.partCounts)).toEqual(Array.from(scratchT.partCounts));
    expect(Array.from(scratchW.ghostCounts)).toEqual(Array.from(scratchT.ghostCounts));
    expect(Array.from(scratchW.ghostOffsets)).toEqual(Array.from(scratchT.ghostOffsets));
    for (let i = 0; i < 6 * BUILDING_INSTANCE_FLOATS; i++) {
      expect(
        Math.abs((scratchW.instanceData[i] ?? 0) - (scratchT.instanceData[i] ?? 0)),
      ).toBeLessThan(1e-5);
    }
    // First 3 slots are solids (0, 3, 0); last 3 slots are ghosts (1, 2, 1).
    expect(scratchW.instanceData[0 * BUILDING_INSTANCE_FLOATS + 15]).toBe(0);
    expect(scratchW.instanceData[1 * BUILDING_INSTANCE_FLOATS + 15]).toBe(3);
    expect(scratchW.instanceData[2 * BUILDING_INSTANCE_FLOATS + 15]).toBe(0);
    expect(scratchW.instanceData[3 * BUILDING_INSTANCE_FLOATS + 15]).toBe(1);
    expect(scratchW.instanceData[4 * BUILDING_INSTANCE_FLOATS + 15]).toBe(2);
    expect(scratchW.instanceData[5 * BUILDING_INSTANCE_FLOATS + 15]).toBe(1);

    // Malformed short preview array safely delegates to TS fallback without throwing.
    const shortPreviewBatch: BuildingRenderBatch = {
      ...previewBatch,
      preview: new Uint8Array([1, 2]),
    };
    setBuildingWasmDisabled(false);
    expect(
      packBuildingBatchInto(shortPreviewBatch, simCam, debugRing().circumferenceM, scratchW),
    ).toBe(6);
    expect(Array.from(scratchW.ghostCounts)).toEqual([1, 1, 0, 0, 0, ...Array(15).fill(0)]);
  });

  it('bounds linear memory statically at 8 pages (-50% vs 16), disposes on idle, and handles chunked >4096 batches (#5830)', () => {
    const bytes = getBuildingWasmBytes();
    expect(bytes).not.toBeNull();
    const mod = new WebAssembly.Module(bytes as BufferSource);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(BUILDING_WASM_MEMORY_PAGES).toBe(8);
    expect(mem.buffer.byteLength).toBe(8 * 65_536);
    expect(() => mem.grow(1)).toThrow(RangeError);

    expect(isBuildingWasmActive()).toBe(true);
    expect(getBuildingWasmMemoryBytesForTest()).toBe(8 * 65_536);
    disposeBuildingWasmInstance();
    expect(getBuildingWasmMemoryBytesForTest()).toBe(0);

    // Chunked Pass-1 + gathered Pass-2 path (limit > 4096 up to 8192) matches TS bit-for-bit.
    const ring = debugRing();
    const cam = { ts0: 0, s: 100, u: 0, h: 2.5 };
    const largeBatch = generateProceduralSettlementBatch(ring, 'chunk-test', cam, 6144, 650);
    const scratchW = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);
    const scratchT = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);

    setBuildingWasmDisabled(false);
    const visW = packBuildingBatchInto(largeBatch, cam, ring.circumferenceM, scratchW, 450);
    expect(getBuildingWasmMemoryBytesForTest()).toBe(8 * 65_536);

    setBuildingWasmDisabled(true);
    const visT = packBuildingBatchInto(largeBatch, cam, ring.circumferenceM, scratchT, 450);

    expect(visW).toBeGreaterThan(0);
    expect(visW).toBe(visT);
    expect(Array.from(scratchW.partCounts)).toEqual(Array.from(scratchT.partCounts));
    expect(Array.from(scratchW.partOffsets)).toEqual(Array.from(scratchT.partOffsets));
    const nFloats = visW * BUILDING_INSTANCE_FLOATS;
    for (let i = 0; i < nFloats; i++) {
      expect(
        Math.abs((scratchW.instanceData[i] ?? 0) - (scratchT.instanceData[i] ?? 0)),
      ).toBeLessThan(1e-5);
    }
  });

  it('packs 2,048 modular parts well under Rule-9 budget via measureBudget', async () => {
    const ring = debugRing();
    const cam = { ts0: 0, s: 100, u: 0, h: 2.5 };
    const batch = generateProceduralSettlementBatch(ring, 'bench-building', cam, 2048, 360);
    const scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);

    setBuildingWasmDisabled(false);
    for (let i = 0; i < 4; i++) packBuildingBatchInto(batch, cam, ring.circumferenceM, scratch);
    const measured = await measureBudget(
      () => {
        packBuildingBatchInto(batch, cam, ring.circumferenceM, scratch);
      },
      { warmups: 4, rounds: 16 },
    );
    // Real budget <= 0.25 ms for 2,048 parts; Rule-9 10x CI limit = 2.50 ms.
    console.info(
      `[building-wasm] pack(2048): raw=${measured.ms.toFixed(4)} ms norm=${measured.normalisedMs.toFixed(4)} ms factor=${measured.runnerFactor.toFixed(2)}`,
    );
    expect(measured.normalisedMs).toBeLessThan(2.5);
  });
});
