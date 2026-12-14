import { expect, it } from 'vitest';
import { appendKeptQueryExtras } from './query-extras.ts';

it('keeps only recognized cylinder selections ahead of the fragment', () => {
  const path = '/r/glasshouse#view';
  expect(appendKeptQueryExtras(path, { cylinder: 'island-three-banded' })).toBe(
    '/r/glasshouse?cylinder=banded-cylinder#view',
  );
  expect(appendKeptQueryExtras(path, { cylinder: 'open' })).toBe(
    '/r/glasshouse?cylinder=open#view',
  );
  for (const cylinder of [null, 'constructor', 'open&telemetry=off', 'unknown']) {
    expect(appendKeptQueryExtras(path, { cylinder })).toBe(path);
  }
});
