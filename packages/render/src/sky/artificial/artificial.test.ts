import { describe, expect, it } from 'vitest';
import { SKY_ARTIFICIAL_WGSL } from './index.ts';

describe('SKY_ARTIFICIAL_WGSL optimization invariants (#736)', () => {
  it('short-circuits intact segment health checks and zero-cycle axis-line arch lighting', () => {
    expect(SKY_ARTIFICIAL_WGSL).toContain('if (deadMaskF < 0.5 && dimMaskF < 0.5)');
    expect(SKY_ARTIFICIAL_WGSL).toContain('if (cycle * globalFlicker <= 0.0)');
  });

  it('gates axis-line outer glow atan2/segment lookup and defers track-sun acos/glare exp', () => {
    expect(SKY_ARTIFICIAL_WGSL).toContain(
      'if (masterBright * limbFade > 1e-5 || distTube < coreOuter)',
    );
    expect(SKY_ARTIFICIAL_WGSL).toContain(
      'if (sunDist < tEnd && (sunPower > 1e-5 || cosStar > 0.985 || discOuter > 0.17))',
    );
    const evalTrackIdx = SKY_ARTIFICIAL_WGSL.indexOf('fn evalTrackSunCore(');
    const deferIdx = SKY_ARTIFICIAL_WGSL.indexOf(
      'if (sunDist < tEnd && (sunPower > 1e-5 || cosStar > 0.985 || discOuter > 0.17))',
      evalTrackIdx,
    );
    const acosIdx = SKY_ARTIFICIAL_WGSL.indexOf('acos(cosStar)', evalTrackIdx);
    expect(deferIdx).toBeGreaterThan(evalTrackIdx);
    expect(acosIdx).toBeGreaterThan(deferIdx);
  });
});
