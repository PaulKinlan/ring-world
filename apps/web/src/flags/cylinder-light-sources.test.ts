// The cylinder-light-sources page flag (task cylinder-light-sources-shader): its inlined name
// matches the render constant the sky passes read, and it reaches the render worker's flags.
import { CYLINDER_LIGHT_SOURCES_FLAG as RENDER_FLAG } from '@arcward/render';
import { describe, expect, it } from 'vitest';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import flag, {
  CYLINDER_LIGHT_SOURCES_FLAG,
  cylinderLightSourcesOn,
} from './cylinder-light-sources.ts';

describe('cylinder-light-sources flag', () => {
  it('uses the name the sky passes read, owned by its task, off by default', () => {
    expect(CYLINDER_LIGHT_SOURCES_FLAG).toBe(RENDER_FLAG);
    expect(flag.name).toBe(RENDER_FLAG);
    expect(flag.task).toBe('cylinder-light-sources-shader');
    expect(flag.defaultEnabled).toBeUndefined();
  });

  it('is registered, switched on only when the link asks for it', () => {
    const all = allFlags();
    expect(all.some((f) => f.name === RENDER_FLAG)).toBe(true);
    expect(flagsOn([], all).some((f) => f.name === RENDER_FLAG)).toBe(false);
    expect(flagsOn([RENDER_FLAG], all).some((f) => f.name === RENDER_FLAG)).toBe(true);
  });

  it('reads the page flags for the main-thread models (cylinderLightSourcesOn)', () => {
    expect(cylinderLightSourcesOn({ flags: ['fly', RENDER_FLAG] })).toBe(true);
    expect(cylinderLightSourcesOn({ flags: ['fly'] })).toBe(false);
    expect(cylinderLightSourcesOn({ flags: [] })).toBe(false);
    // A test stub App without flags reads as off.
    expect(cylinderLightSourcesOn({})).toBe(false);
  });
});
