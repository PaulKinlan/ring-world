import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createFlightDeckUi } from './ui.ts';

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

const cleanup: Array<() => void> = [];

afterEach(async () => {
  for (const fn of cleanup.splice(0)) fn();
  document.body.classList.remove('aw-clean');
  await page.viewport(1280, 720);
});

describe('flight-deck browser layout clearance', () => {
  it('lifts above bare-/ audio-captions and toast at 1440x900 and stays clear at 960x768 and 390x844', async () => {
    await page.viewport(1440, 900);
    const ui = createFlightDeckUi({ doc: document });
    cleanup.push(() => ui.destroy());
    ui.setVisible(true);

    // Dormant empty audio-captions keeps default bottom: 12px.
    const captions = document.createElement('div');
    captions.className = 'aw-panel aw-p-audio-captions';
    captions.style.cssText =
      'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);width:364px;min-height:29px;';
    document.body.append(captions);
    cleanup.push(() => captions.remove());
    expect(getComputedStyle(ui.root).bottom).toBe('12px');

    // Active bare-/ Sound: On / Captions: On lifts flight deck cleanly above captions (0 px overlap).
    const controls = document.createElement('div');
    controls.className = 'aw-cap-controls';
    controls.textContent = 'Sound: On Captions: On';
    controls.style.cssText = 'height:29px;';
    captions.append(controls);
    expect(getComputedStyle(ui.root).bottom).toBe('64px');
    expect(rectsOverlap(ui.root.getBoundingClientRect(), captions.getBoundingClientRect())).toBe(
      false,
    );

    // Adding a live caption pill lifts flight deck further to 116px with 0 px overlap.
    const pill = document.createElement('div');
    pill.className = 'aw-cap-pill';
    pill.textContent = 'AHEAD Living canopy & chorus';
    pill.style.cssText = 'height:28px;';
    captions.prepend(pill);
    expect(getComputedStyle(ui.root).bottom).toBe('116px');
    expect(rectsOverlap(ui.root.getBoundingClientRect(), captions.getBoundingClientRect())).toBe(
      false,
    );

    // Split-screen 960x768 corridor keeps flight deck clear of bottom-left (right=325) & bottom-right (left=636).
    await page.viewport(960, 768);
    const midRect = ui.root.getBoundingClientRect();
    expect(midRect.left).toBeGreaterThanOrEqual(325);
    expect(midRect.right).toBeLessThanOrEqual(636);
    expect(rectsOverlap(midRect, captions.getBoundingClientRect())).toBe(false);

    // Mobile 390x844 stays strictly on-screen.
    await page.viewport(390, 844);
    const mobRect = ui.root.getBoundingClientRect();
    expect(mobRect.left).toBeGreaterThanOrEqual(0);
    expect(mobRect.right).toBeLessThanOrEqual(390);
    expect(mobRect.top).toBeGreaterThanOrEqual(0);
    expect(mobRect.bottom).toBeLessThanOrEqual(844);

    // 4-selector Clean View hides flight deck cleanly.
    document.body.classList.add('aw-clean');
    expect(getComputedStyle(ui.root).display).toBe('none');
  });
});
