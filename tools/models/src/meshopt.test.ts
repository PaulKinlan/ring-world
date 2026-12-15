import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { MODEL_VERTEX_LAYOUT } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { decodeModelGlb } from './glb/glb.ts';
import {
  auditSurfaceFallbackAssets,
  compressGlbWithMeshopt,
  EXT_MESHOPT_COMPRESSION,
  encodeIndexBufferMeshopt,
  encodeVertexBufferMeshopt,
  type MeshoptCompressionOptions,
  type MeshoptGlbResult,
  type SurfaceAuditReport,
  type SurfaceFallbackEntry,
} from './meshopt.ts';
import { inflateMeshoptGlb } from './meshopt-decode.ts';

function collectSampleGlbs(modelsDir: string, limit: number): string[] {
  const out: string[] = [];
  function walk(dir: string) {
    if (out.length >= limit) return;
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (out.length >= limit) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.glb')) out.push(full);
    }
  }
  walk(modelsDir);
  return out;
}

function readGlbJson(bytes: Uint8Array): Record<string, unknown> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jlen = dv.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jlen)));
}

describe('meshopt compression', () => {
  it('deterministically encodes synthetic stride-24 vertex buffers across small and large counts', () => {
    const stride = MODEL_VERTEX_LAYOUT.strideBytes;
    for (const count of [1, 3, 64, 2048, 10000]) {
      const bytes = new Uint8Array(count * stride);
      const dv = new DataView(bytes.buffer);
      for (let i = 0; i < count; i++) {
        const q = (i % 16) * 0.25;
        dv.setFloat32(i * stride, q, true);
        dv.setFloat32(i * stride + 4, (i >> 4) * 0.5, true);
        dv.setFloat32(i * stride + 8, ((i * 7) % 11) * 0.125, true);
        dv.setInt16(i * stride + 12, i % 2 === 0 ? 0 : 16383, true);
        dv.setInt16(i * stride + 14, i % 3 === 0 ? -16383 : 0, true);
        dv.setUint16(i * stride + 16, (i % 4) * 16383, true);
        dv.setUint16(i * stride + 18, ((i + 1) % 4) * 16383, true);
        dv.setUint8(i * stride + 20, 5);
        dv.setUint8(i * stride + 21, 255);
        dv.setUint8(i * stride + 22, 255);
        dv.setUint8(i * stride + 23, 0);
      }

      const encoded = encodeVertexBufferMeshopt(bytes, count, stride);
      expect(encoded[0]).toBe(0xa0);
      expect(encodeVertexBufferMeshopt(bytes, count, stride)).toEqual(encoded);
      if (count >= 64) {
        expect(encoded.byteLength).toBeLessThan(bytes.byteLength * 0.5);
      }
    }
    expect(encodeVertexBufferMeshopt(new Uint8Array(0), 0, stride)).toEqual(
      new Uint8Array([0xa0, 0x00]),
    );
  });

  it('compresses Uint16Array and Uint32Array index buffers', () => {
    const seqU16 = new Uint16Array(3000);
    for (let i = 0; i < seqU16.length; i++) seqU16[i] = i;
    const encSeq = encodeIndexBufferMeshopt(seqU16);
    expect(encSeq[0]).toBe(0xe0);
    expect(encSeq.byteLength).toBeLessThan(200);

    const grid = new Uint32Array(600);
    let ptr = 0;
    for (let q = 0; q < 100; q++) {
      const a = q * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      grid[ptr++] = a;
      grid[ptr++] = b;
      grid[ptr++] = c;
      grid[ptr++] = c;
      grid[ptr++] = b;
      grid[ptr++] = d;
    }
    const encGrid = encodeIndexBufferMeshopt(grid);
    expect(encGrid.byteLength).toBeLessThan(grid.byteLength);
  });

  it('compresses real repo runtime GLBs by >= 50% raw and >= 65% gzipped with 0.0m vertex error', () => {
    const modelsDir = join(process.cwd(), '../../assets/models');
    const samples = collectSampleGlbs(modelsDir, 5);
    expect(samples.length).toBe(5);

    let sumRaw = 0;
    let sumCompressed = 0;
    let sumGzipped = 0;
    const opts: MeshoptCompressionOptions = { maxPositionErrorM: 1e-5 };
    for (const file of samples) {
      const disk = new Uint8Array(readFileSync(file));
      const raw = inflateMeshoptGlb(disk);
      const res: MeshoptGlbResult = compressGlbWithMeshopt(raw, opts);
      expect(res.rawBytes).toBe(raw.byteLength);
      expect(res.maxVertexErrorM).toBe(0);
      expect(res.ratio).toBeLessThan(0.5);
      expect(() => compressGlbWithMeshopt(res.bytes, opts)).toThrow(
        /already EXT_meshopt_compression/,
      );

      const json = readGlbJson(res.bytes);
      expect(json.extensionsUsed).toContain(EXT_MESHOPT_COMPRESSION);
      expect(json.extensionsRequired).toContain(EXT_MESHOPT_COMPRESSION);

      const decoded = decodeModelGlb(res.bytes);
      expect(decoded.positions.length).toBeGreaterThan(0);

      sumRaw += res.rawBytes;
      sumCompressed += res.compressedBytes;
      sumGzipped += gzipSync(res.bytes).byteLength;
    }

    expect(sumCompressed / sumRaw).toBeLessThan(0.5);
    expect(sumGzipped / sumRaw).toBeLessThan(0.35);
  });

  it('produces a non-destructive read-only audit of redundant 2K fallback surface assets', () => {
    const surfacesDir = join(process.cwd(), '../../assets/surfaces');
    expect(existsSync(surfacesDir)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(surfacesDir, 'manifest.json'), 'utf8')) as {
      surfaces: readonly unknown[];
    };
    const expectedFiles = manifest.surfaces.length * 2;
    const report: SurfaceAuditReport = auditSurfaceFallbackAssets(surfacesDir);
    expect(report.fallback2kFiles).toBe(0);
    expect(report.fallback2kBytes).toBe(0);
    expect(report.potentialSavingsBytes).toBe(0);
    expect(report.redundantFallback2kFiles).toEqual([]);
    expect(report.fallback1kFiles).toBe(expectedFiles);
    expect(report.bc2kFiles).toBe(expectedFiles);

    // Synthetic probe still detects redundant 2K fallback PNGs whenever peers exist.
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-surface-audit-'));
    try {
      for (const sub of ['2k/fallback', '1k/fallback', '2k/bc', '1k/bc']) {
        mkdirSync(join(tmp, sub), { recursive: true });
      }
      writeFileSync(join(tmp, '2k/fallback/rock.normal.png'), new Uint8Array(1234));
      writeFileSync(join(tmp, '1k/fallback/rock.normal.png'), new Uint8Array(400));
      writeFileSync(join(tmp, '2k/bc/rock.normal.ktx2'), new Uint8Array(900));
      const syn = auditSurfaceFallbackAssets(tmp);
      const entry: SurfaceFallbackEntry | undefined = syn.redundantFallback2kFiles[0];
      expect(entry?.hasBc2kPeer).toBe(true);
      expect(entry?.hasFallback1kPeer).toBe(true);
      expect(syn.fallback2kFiles).toBe(1);
      expect(syn.potentialSavingsBytes).toBe(1234);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
