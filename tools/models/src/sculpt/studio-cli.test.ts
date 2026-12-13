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
    }
  });

  it('rejects unknown preset IDs cleanly without throwing', () => {
    const res = buildWave44StudioPreset({ presetId: '../../../etc/passwd' });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('INVALID_PRESET');
  });
});
