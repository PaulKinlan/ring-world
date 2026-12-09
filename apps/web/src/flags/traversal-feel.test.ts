import { TRAVERSAL_FEEL_FLAG } from '@arcward/sim';
import { describe, expect, it } from 'vitest';
import { buildWebEntries } from '../flag-hub/presets.ts';
import { allFlags } from '../skeleton/flags.ts';
import flag from './traversal-feel.ts';

describe('apps/web/src/flags/traversal-feel', () => {
  it('registers the traversal-feel worker flag and auto-discovers in Flag Hub', () => {
    expect(flag.name).toBe(TRAVERSAL_FEEL_FLAG);
    expect(flag.turnsOn.length).toBeGreaterThan(10);
    const flags = allFlags();
    expect(flags.some((f) => f.name === TRAVERSAL_FEEL_FLAG)).toBe(true);
    expect(buildWebEntries(flags).some((e) => e.id === TRAVERSAL_FEEL_FLAG)).toBe(true);
  });
});
