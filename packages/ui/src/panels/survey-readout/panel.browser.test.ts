import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';

describe('survey-readout', () => {
  it('is an empty slot until survey-pointer fills it', () => {
    const { panel } = mountFake();
    const el = panel('survey-readout');
    expect(el.childElementCount).toBe(0);
    expect(getComputedStyle(el).display).toBe('none');
  });
});
