import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';
import { fakeState } from '../../testing.ts';
import { FLY_MODE_TOAST } from './panel.ts';

describe('mode', () => {
  it('switches between walk and fly, blurs the clicked button, and shows the fly toast', () => {
    const { root, panel, api, ui } = mountFake();
    const [walk, fly] = [...panel('mode').querySelectorAll('button')];
    expect(walk?.getAttribute('aria-pressed')).toBe('true');
    fly?.focus();
    fly?.click();
    expect(document.activeElement).not.toBe(fly);
    fly?.click();
    ui.flush();
    expect(api.callsOf('setMode')).toEqual([['fly']]);
    expect(fly?.getAttribute('aria-pressed')).toBe('true');
    expect(walk?.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('.aw-toast')?.textContent).toBe(FLY_MODE_TOAST);
    const tools = panel('mode').querySelector<HTMLElement>('[data-role="fly-tools"]');
    expect(tools?.hidden).toBe(false);
    walk?.focus();
    walk?.click();
    expect(document.activeElement).not.toBe(walk);
    ui.flush();
    expect(tools?.hidden).toBe(true);
  });

  it('toasts once when entering fly externally, and stays silent when mounted already flying', () => {
    const first = mountFake();
    first.ui.update({ mode: 'fly' });
    first.ui.flush();
    expect(first.root.querySelector('.aw-toast')?.textContent).toBe(FLY_MODE_TOAST);

    const alreadyFlying = mountFake({ initial: fakeState({ mode: 'fly' }) });
    alreadyFlying.ui.flush();
    expect(alreadyFlying.root.querySelector('.aw-toast')?.textContent).toBe('');
    expect(
      alreadyFlying.panel('mode').querySelector<HTMLElement>('[data-role="fly-tools"]')?.hidden,
    ).toBe(false);
  });

  it('wires fly speed presets (clearing highlight on wheel/speed key) and debug hops', () => {
    const { panel, api } = mountFake({ initial: fakeState({ mode: 'fly' }) });
    const speedBtn = panel('mode').querySelector<HTMLButtonElement>('button[data-speed-log10="4"]');
    expect(speedBtn?.textContent).toBe('10 km/s');
    speedBtn?.focus();
    speedBtn?.click();
    expect(document.activeElement).not.toBe(speedBtn);
    expect(speedBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(api.callsOf('setFlySpeedLog10')).toEqual([[4]]);

    window.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
    expect(speedBtn?.getAttribute('aria-pressed')).toBe('false');

    const maxBtn = panel('mode').querySelector<HTMLButtonElement>('button[data-speed-log10="6"]');
    maxBtn?.click();
    expect(maxBtn?.getAttribute('aria-pressed')).toBe('true');
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'BracketLeft' }));
    expect(maxBtn?.getAttribute('aria-pressed')).toBe('false');

    const hopIds = ['ground', 'up-200m', 'up-5km', 'orbit-50km', 'fwd-10km', 'fwd-500km'] as const;
    for (const id of hopIds) {
      const btn = panel('mode').querySelector<HTMLButtonElement>(`button[data-hop="${id}"]`);
      expect(btn).not.toBeNull();
      btn?.focus();
      btn?.click();
      expect(document.activeElement).not.toBe(btn);
    }
    expect(api.callsOf('debugHop')).toEqual(hopIds.map((id) => [id]));
  });

  it('omits fly tools when neither optional callback is supplied', () => {
    const { panel } = mountFake({
      initial: fakeState({ mode: 'fly' }),
      setFlySpeedLog10: undefined,
      debugHop: undefined,
    });
    expect(panel('mode').querySelector('[data-role="fly-tools"]')).toBeNull();
  });
});
