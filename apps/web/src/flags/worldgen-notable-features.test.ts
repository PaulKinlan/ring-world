import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import flag from './worldgen-notable-features.ts';

describe('worldgen-notable-features flag', () => {
  it('registers uniquely in allFlags() under ?flags=worldgen-notable-features', () => {
    const flags = allFlags();
    const matches = flags.filter((f) => f.name === 'worldgen-notable-features');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.task).toBe('worldgen-notable-features');
  });

  it('captures host canvas in configure and safely handles missing document in headless Node', () => {
    const o = {
      canvas: {} as HTMLCanvasElement,
      message: {} as HTMLElement,
      location: { pathname: '/', search: '?flags=worldgen-notable-features', hash: '' },
    } as AppOptions;
    flag.configure?.(o);

    const { spec } = ringSpecFromName('flag-test', presets.small);
    const fakeApp = {
      spec: undefined,
    } as unknown as App;
    expect(flag.apply?.(fakeApp)).toBeUndefined();
    expect(spec.ringClass).toBe('small');
  });
});
