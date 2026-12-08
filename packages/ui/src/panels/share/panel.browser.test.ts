import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('share', () => {
  it('copies a link with the current place, view and time, and says so', async () => {
    const { panel, api, root, ui } = mountFake();
    ui.update({
      address: { ...api.initial.address, t: 0.6, look: [180, -10] },
    });
    panel('share').querySelector('button')?.click();
    await tick();
    expect(api.callsOf('copyText')).toEqual([
      ['https://arcward.test/r/brightwater/kalo/1.5,-2?t=0.6&look=180,-10&flags=hud'],
    ]);
    const toast = root.querySelector('[role="status"].aw-toast');
    expect(toast?.textContent).toBe('Link copied');
    expect(toast?.classList.contains('aw-show')).toBe(true);
  });

  it('shows the link when the clipboard refuses', async () => {
    const { panel, root } = mountFake({
      copyText: () => Promise.reject(new Error('denied')),
    });
    panel('share').querySelector('button')?.click();
    await tick();
    await tick();
    const field = panel('share').querySelector('input') as HTMLInputElement;
    expect(field.hidden).toBe(false);
    expect(field.value).toBe(
      'https://arcward.test/r/brightwater/kalo/1.5,-2?t=0.25&look=90,5&flags=hud',
    );
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(field.value.length);
    expect(getComputedStyle(field).pointerEvents).toBe('auto');
    expect(root.querySelector('.aw-toast')?.textContent).toBe('Copy the link from the box');
  });
});
