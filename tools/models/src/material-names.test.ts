import { describe, expect, it } from 'vitest';
import { materialNameErrors } from './material-names.ts';

describe('materialNameErrors (per-model material names, #2320)', () => {
  it('accepts a list that names every id used, in any order', () => {
    expect(materialNameErrors('prop/a', ['stone', 'glass', 'hull-metal'], 2)).toEqual([]);
  });

  it('reports an id with no name', () => {
    expect(materialNameErrors('prop/a', ['stone'], 2)).toEqual([
      "prop/a: material id 2 is used but 'materials' names only 1 (ids 0..0)",
    ]);
  });

  it('reports each name that is not a valid material name', () => {
    expect(materialNameErrors('prop/a', ['Stone', 'hull metal', 'glass'], 2)).toEqual([
      "prop/a: material name 'Stone' (id 0) is not valid: use lower-case letters, digits and inner hyphens",
      "prop/a: material name 'hull metal' (id 1) is not valid: use lower-case letters, digits and inner hyphens",
    ]);
  });

  it('reports a name used for two ids', () => {
    expect(materialNameErrors('prop/a', ['stone', 'stone'], 1)).toEqual([
      "prop/a: material name 'stone' is listed for ids 0 and 1",
    ]);
  });

  it('guards non-array materials, invalid maxMaterialId, empty lists, and non-string entries', () => {
    expect(materialNameErrors('prop/a', null as unknown as string[], 0)).toEqual([
      "prop/a: 'materials' must be an array of material names",
    ]);
    expect(materialNameErrors('prop/a', ['stone'], Number.NaN)).toEqual([
      'prop/a: invalid maxMaterialId NaN',
    ]);
    expect(materialNameErrors('prop/a', ['stone'], -1)).toEqual([
      'prop/a: invalid maxMaterialId -1',
    ]);
    expect(materialNameErrors('prop/a', [], 0)).toEqual([
      "prop/a: material id 0 is used but 'materials' names only 0 (no material names listed)",
    ]);
    expect(materialNameErrors('prop/a', [123 as unknown as string], 0)).toEqual([
      "prop/a: material name '123' (id 0) is not valid: use lower-case letters, digits and inner hyphens",
    ]);
  });
});
