import { describe, expect, it } from 'vitest';
import { type LoadedContent, ringClasses, starClasses, validateContent } from './index.ts';

function cloneContent(): LoadedContent {
  const rcs = ringClasses.map((r) => structuredClone(r));
  const scs = starClasses.map((s) => structuredClone(s));
  return {
    ringClasses: rcs,
    starClasses: scs,
    materials: [],
    provinceStyles: [],
    files: {
      ringClasses: rcs.map((data) => ({ file: `ring-classes/${data.id}.json`, data })),
      starClasses: scs.map((data) => ({ file: `star-classes/${data.id}.json`, data })),
      materials: [],
      provinceStyles: [],
    },
  };
}

describe('ring-class atmosphereProfile data (#287)', () => {
  it('defines a distinct linear scattering tint for each shipped ring class', () => {
    const keys = new Set<string>();
    for (const rc of ringClasses) {
      expect(rc.atmosphereProfile, `${rc.id} missing atmosphereProfile`).toBeDefined();
      const tint = rc.atmosphereProfile?.tintRGB;
      expect(tint).toBeDefined();
      keys.add(tint?.join(',') ?? '');
    }
    expect(keys.size).toBe(ringClasses.length);
  });

  it('allows custom ring classes that omit atmosphereProfile (open ring-class contract)', () => {
    const c = cloneContent();
    delete c.files.ringClasses[0]?.data.atmosphereProfile;
    expect(validateContent(c)).toEqual([]);
  });

  it('rejects unknown starClass, zero RGB vectors, and inverted density/haze ranges', () => {
    const firstProfile = (c: LoadedContent) => {
      const p = c.files.ringClasses[0]?.data.atmosphereProfile;
      if (!p) throw new Error('expected atmosphereProfile');
      return p;
    };
    const badStar = cloneContent();
    firstProfile(badStar).starClass = 'nonexistent-star';
    expect(validateContent(badStar).some((i) => i.message.includes('starClass'))).toBe(true);

    const zeroTint = cloneContent();
    firstProfile(zeroTint).tintRGB = [0, 0, 0];
    expect(validateContent(zeroTint).some((i) => i.message.includes('tintRGB'))).toBe(true);

    const badDensity = cloneContent();
    firstProfile(badDensity).density = [1.2, 0.8];
    expect(validateContent(badDensity).some((i) => i.message.includes('density'))).toBe(true);

    const badHaze = cloneContent();
    firstProfile(badHaze).haze = [0.5, 0.2];
    expect(validateContent(badHaze).some((i) => i.message.includes('haze'))).toBe(true);
  });
});
