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
});
