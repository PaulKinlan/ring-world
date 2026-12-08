import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { mountFake } from '../../test-mount.ts';

describe('compass tape (#301)', () => {
  it('displays spinward/rimward heading, shifts tape transform on look updates, and hides in clean view', async () => {
    await page.viewport(1280, 720);
    const { ui, panel, api } = mountFake();
    const el = panel('compass');
    const readout = el.querySelector<HTMLElement>('.aw-compass-readout');
    const track = el.querySelector<HTMLElement>('.aw-compass-track');

    // Initial fakeApi address has look: [90, 5] -> 090° Rim +u.
    expect(getComputedStyle(el).display).not.toBe('none');
    expect(readout?.textContent).toBe('090° Rim +u');
    const t90 = track?.style.transform;
    expect(t90).toContain('translate3d(');

    ui.update({ address: { ...api.initial.address, look: [0, 0] } });
    ui.flush();
    expect(readout?.textContent).toBe('000° Spinward');
    expect(track?.style.transform).not.toBe(t90);

    ui.update({ address: { ...api.initial.address, look: [180, 12] } });
    ui.flush();
    expect(readout?.textContent).toBe('180° Anti-spin');

    ui.update({ address: { ...api.initial.address, look: [270, -5] } });
    ui.flush();
    expect(readout?.textContent).toBe('270° Rim -u');

    // H clean view hides the compass tape cleanly with the rest of the HUD.
    ui.toggleCleanView?.(true);
    expect(getComputedStyle(el).display).toBe('none');
    ui.toggleCleanView?.(false);
    expect(getComputedStyle(el).display).not.toBe('none');
  });
});
