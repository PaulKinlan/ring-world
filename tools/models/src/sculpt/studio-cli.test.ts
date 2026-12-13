import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeModelGlb } from '../glb/glb.ts';
import { buildWave44StudioPreset, WAVE44_STUDIO_PRESETS } from './studio-cli.ts';

describe('Wave 44 studio-cli preset bridge (#5875)', () => {
  it('builds valid MODEL_VERTEX_LAYOUT 3-LOD .glb buffers for every allowlisted preset', () => {
    expect(WAVE44_STUDIO_PRESETS.length).toBeGreaterThanOrEqual(4);
    for (const preset of WAVE44_STUDIO_PRESETS) {
      const res = buildWave44StudioPreset({
        presetId: preset.id,
        sdfBlend: 0.4,
        subdivideLevel: 1,
        taubinIterations: 2,
        creaseDeg: preset.defaultCreaseDeg,
      });
      expect(res.ok, `${preset.id}: ${res.error ?? ''}`).toBe(true);
      expect(res.glbBase64).toBeTruthy();
      expect(res.triangleCounts?.[0]).toBeGreaterThan(10);

      const decoded = decodeModelGlb(new Uint8Array(Buffer.from(res.glbBase64 ?? '', 'base64')));
      expect(decoded.lods.length).toBe(3);
      expect(decoded.positions.length).toBeGreaterThan(0);

      if (preset.id !== 'wave44/explorer-suit') {
        // Closed procedural Wave 44 SDF/subd presets must stay watertight (`0` boundary edges).
        const lod0 = decoded.lods[0];
        if (!lod0) throw new Error(`${preset.id}: missing LOD 0`);
        const idx = decoded.indices.subarray(lod0.firstIndex, lod0.firstIndex + lod0.indexCount);
        const edgeCounts = new Map<string, number>();
        const posKey = (vi: number) =>
          `${decoded.positions[vi * 3]?.toFixed(4)},${decoded.positions[vi * 3 + 1]?.toFixed(4)},${decoded.positions[vi * 3 + 2]?.toFixed(4)}`;
        for (let i = 0; i < idx.length; i += 3) {
          const ks = [posKey(idx[i] ?? 0), posKey(idx[i + 1] ?? 0), posKey(idx[i + 2] ?? 0)];
          for (let e = 0; e < 3; e++) {
            const a = ks[e] ?? '';
            const b = ks[(e + 1) % 3] ?? '';
            const key = a < b ? `${a}|${b}` : `${b}|${a}`;
            edgeCounts.set(key, (edgeCounts.get(key) ?? 0) + 1);
          }
        }
        let boundaryEdges = 0;
        for (const c of edgeCounts.values()) if (c === 1) boundaryEdges++;
        expect(boundaryEdges, `${preset.id} boundary edges`).toBe(0);
      }
    }
  });

  it('rejects unknown preset IDs cleanly without throwing', () => {
    const res = buildWave44StudioPreset({ presetId: '../../../etc/passwd' });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('INVALID_PRESET');
  });

  it('flushes >64 KiB JSON stdout over a pipe without truncating', async () => {
    const cliPath = resolve(import.meta.dirname, 'studio-cli.ts');
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolveRun, rejectRun) => {
        const child = spawn(
          process.execPath,
          ['--experimental-strip-types', cliPath, '--json-stdin'],
          { stdio: ['pipe', 'pipe', 'pipe'] },
        );
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        child.stdout.on('data', (c: Buffer) => out.push(c));
        child.stderr.on('data', (c: Buffer) => err.push(c));
        child.on('error', rejectRun);
        child.on('close', (code) => {
          resolveRun({
            code,
            stdout: Buffer.concat(out).toString('utf8'),
            stderr: Buffer.concat(err).toString('utf8'),
          });
        });
        child.stdin.end(JSON.stringify({ presetId: 'wave44/explorer-suit' }));
      },
    );

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(65_536);
    const parsed = JSON.parse(result.stdout.trim()) as {
      ok: boolean;
      presetId: string;
      glbBase64?: string;
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.presetId).toBe('wave44/explorer-suit');
    expect(parsed.glbBase64?.length).toBeGreaterThan(50_000);
  });
});
