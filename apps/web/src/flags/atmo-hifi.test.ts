import { describe, expect, it } from 'vitest';
import type { AppOptions } from '../app.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import { allFlags } from '../skeleton/flags.ts';
import atmoHifiFlag from './atmo-hifi.ts';

describe('?flags=atmo-hifi', () => {
  it('registers uniquely in allFlags() under atmo-hifi', () => {
    const matches = allFlags().filter((f) => f.name === 'atmo-hifi');
    expect(matches).toHaveLength(1);
    expect(matches[0]?.task).toBe('render-atmosphere-hifi');
  });

  it('strips legacy M1 render-sky and render-atmosphere default workerFlags declaratively when enabled', () => {
    const opts = {
      workerFlags: [
        'render-sky',
        'render-atmosphere',
        'render-terrain',
        'ui-onboarding-and-privacy',
      ],
    } as unknown as AppOptions;
    configureDeclarativeBoot(atmoHifiFlag, opts);
    expect(opts.workerFlags).toEqual(['render-terrain', 'ui-onboarding-and-privacy']);
  });
});
