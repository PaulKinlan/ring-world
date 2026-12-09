// Verifies the Cloudflare Workers (`workerd`) conditional entry point for `@arcward/content` (#878)
// matches the Vite `import.meta.glob` default entry point across all content sets and helpers.
import { describe, expect, it } from 'vitest';
import * as defaultEntry from './index.ts';
import * as workerdEntry from './workerd.ts';

describe('@arcward/content workerd entry (#878)', () => {
  it('exports the exact same public symbols as src/index.ts', () => {
    expect(Object.keys(workerdEntry).sort()).toEqual(Object.keys(defaultEntry).sort());
  });

  it('loads identical ring classes, star classes, materials, province styles, plants, and water looks', () => {
    expect(workerdEntry.ringClasses).toEqual(defaultEntry.ringClasses);
    expect(workerdEntry.starClasses).toEqual(defaultEntry.starClasses);
    expect(workerdEntry.materials).toEqual(defaultEntry.materials);
    expect(workerdEntry.provinceStyles).toEqual(defaultEntry.provinceStyles);
    expect(workerdEntry.plantSpecies()).toEqual(defaultEntry.plantSpecies());
    expect(workerdEntry.waterLooks()).toEqual(defaultEntry.waterLooks());
    expect(workerdEntry.validate()).toEqual([]);
    expect(() => workerdEntry.assertValid()).not.toThrow();
    expect(workerdEntry.validateWater()).toEqual([]);

    for (const rc of defaultEntry.ringClasses) {
      expect(workerdEntry.ringClass(rc.id)).toEqual(rc);
    }
    for (const sc of defaultEntry.starClasses) {
      expect(workerdEntry.starClass(sc.id)).toEqual(sc);
    }
    for (const mat of defaultEntry.materials) {
      expect(workerdEntry.material(mat.key)).toEqual(mat);
    }
    for (const ps of defaultEntry.provinceStyles) {
      expect(workerdEntry.plantSpeciesFor(ps.id)).toEqual(defaultEntry.plantSpeciesFor(ps.id));
      expect(workerdEntry.waterLookFor(ps.id)).toEqual(defaultEntry.waterLookFor(ps.id));
    }
  });
});
