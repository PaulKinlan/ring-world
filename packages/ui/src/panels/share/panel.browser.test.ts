import { describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mountFake } from '../../test-mount.ts';

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('share', () => {
  it('renders as a compact floating pill and copies a link with place, view and time', async () => {
    const { panel, api, root, ui } = mountFake();
    const shareEl = panel('share');
    expect(getComputedStyle(shareEl).paddingTop).toBe('0px');
    ui.update({
      address: { ...api.initial.address, t: 0.6, look: [180, -10] },
    });
    shareEl.querySelector('button')?.click();
    await tick();
    expect(api.callsOf('copyText')).toEqual([
      ['https://arcward.test/r/brightwater/kalo/1.5,-2?t=0.6&look=180,-10&flags=hud'],
    ]);
    const toast = root.querySelector('[role="status"].aw-toast');
    expect(toast?.textContent).toBe('Link copied');
    expect(toast?.classList.contains('aw-show')).toBe(true);
  });

  it('expands to show the link when the clipboard refuses and closes on Escape', async () => {
    const { panel, root } = mountFake({
      copyText: () => Promise.reject(new Error('denied')),
    });
    const shareEl = panel('share');
    const button = shareEl.querySelector('button') as HTMLButtonElement;
    button.click();
    await tick();
    await tick();
    const field = shareEl.querySelector('input') as HTMLInputElement;
    expect(field.hidden).toBe(false);
    expect(field.value).toBe(
      'https://arcward.test/r/brightwater/kalo/1.5,-2?t=0.25&look=90,5&flags=hud',
    );
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(field.value.length);
    expect(getComputedStyle(field).pointerEvents).toBe('auto');
    expect(parseFloat(getComputedStyle(shareEl).paddingTop)).toBeGreaterThan(0);
    expect(root.querySelector('.aw-toast')?.textContent).toBe('Copy the link from the box');
    await userEvent.keyboard('{Escape}');
    expect(field.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });
});
