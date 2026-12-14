import { expect, it } from 'vitest';
import { appendKeptQueryExtras } from './query-extras.ts';

it('keeps bounded cylinder slugs ahead of the fragment', () => {
  const path = '/r/glasshouse#view';
  expect(appendKeptQueryExtras(path, { cylinder: 'island-three-banded' })).toBe(
    '/r/glasshouse?cylinder=island-three-banded#view',
  );
  expect(appendKeptQueryExtras(path, { cylinder: 'open' })).toBe(
    '/r/glasshouse?cylinder=open#view',
  );
  for (const cylinder of [null, '', 'open&telemetry=off', 'open#other', 'a'.repeat(33)]) {
    expect(appendKeptQueryExtras(path, { cylinder })).toBe(path);
  }
});
