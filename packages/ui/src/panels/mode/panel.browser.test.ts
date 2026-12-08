import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';

describe('mode', () => {
  it('switches between walk and fly', () => {
    const { panel, api, ui } = mountFake();
    const [walk, fly] = [...panel('mode').querySelectorAll('button')];
    expect(walk?.getAttribute('aria-pressed')).toBe('true');
    fly?.click();
    fly?.click();
    ui.flush();
    expect(api.callsOf('setMode')).toEqual([['fly']]);
    expect(fly?.getAttribute('aria-pressed')).toBe('true');
    expect(walk?.getAttribute('aria-pressed')).toBe('false');
  });
});
