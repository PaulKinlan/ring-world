import { expect, it, vi } from 'vitest';
import {
  readLifeDensityPreference,
  resolveEffectiveLifeDensity,
  writeLifeDensityPreference,
} from './life-density.ts';
import { loadOptionsPreferences, saveOptionsPreferences } from './preferences.ts';

it('round trips without losing options, including foreign fields', () => {
  let raw = '{"audioMuted":true,"other":42}';
  const storage = {
    getItem: () => raw,
    setItem: (key: string, v: string) => {
      expect(key).toBe('arcward.options.v1');
      raw = v;
    },
  };
  expect(readLifeDensityPreference(storage)).toBe('serene');
  writeLifeDensityPreference('rich', storage);
  saveOptionsPreferences(loadOptionsPreferences(storage), storage);
  expect(readLifeDensityPreference(storage)).toBe('rich');
  expect(JSON.parse(raw)).toMatchObject({ other: 42, audioMuted: true });
  raw = 'bad JSON';
  expect(readLifeDensityPreference(storage)).toBe('serene');
  expect(readLifeDensityPreference(null)).toBe('serene');
  expect(
    readLifeDensityPreference({
      getItem: vi.fn(() => {
        throw Error();
      }),
    }),
  ).toBe('serene');
});

it('honours debug overrides but never activates on low start', () => {
  expect(resolveEffectiveLifeDensity('minimal', false, '?lifeDensity=rich')).toBe('rich');
  expect(resolveEffectiveLifeDensity('rich', true, '?lifeDensity=rich')).toBe('minimal');
  expect(resolveEffectiveLifeDensity('rich', false, '?lifeDensity=unknown')).toBe('rich');
});
