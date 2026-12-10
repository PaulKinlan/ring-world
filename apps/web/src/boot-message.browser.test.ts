// Real Chromium layout regression test for `#boot-message` in `apps/web/index.html`:
// verifies 0px overlap below `.aw-panel.aw-p-compass` on desktop (1440x900),
// viewport containment on mobile (390x844), Clean View hide across all 3 selectors,
// and `@media (forced-colors: active)` parity with zero `!important`.
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import indexHtml from '../index.html?raw';

function extractInlineStyle(html: string): string {
  const match = html.match(/<style>([\s\S]*?)<\/style>/i);
  if (!match?.[1]) {
    throw new Error('Expected inline <style> block in apps/web/index.html');
  }
  return match[1];
}

describe('#boot-message layout and accessibility (Chromium)', () => {
  it('clears the top-center compass at 1440x900, stays inside 390x844 mobile, hides in Clean View, and has forced-colors parity', async () => {
    const css = extractInlineStyle(indexHtml);
    expect(css).not.toContain('!important');
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toContain('forced-color-adjust: auto');
    expect(css).toContain('CanvasText');

    const styleEl = document.createElement('style');
    styleEl.textContent = css;
    document.head.appendChild(styleEl);

    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const compass = document.createElement('div');
    compass.className = 'aw-panel aw-p-compass';
    compass.style.position = 'fixed';
    compass.style.top = '12px';
    compass.style.left = '50%';
    compass.style.transform = 'translateX(-50%)';
    compass.style.width = '240px';
    compass.style.height = '42px';
    uiRoot.appendChild(compass);

    const msg = document.createElement('div');
    msg.id = 'boot-message';
    msg.setAttribute('role', 'status');
    msg.dataset.kind = 'warning';
    msg.textContent =
      'That link could not be opened (Invalid sector coordinates). Here is a random ring instead.';

    document.body.append(uiRoot, msg);

    try {
      // 1. Desktop 1440x900: sits cleanly below `.aw-p-compass` with 0px overlap.
      await page.viewport(1440, 900);
      const compassRect = compass.getBoundingClientRect();
      const desktopRect = msg.getBoundingClientRect();
      expect(desktopRect.width).toBeGreaterThan(100);
      expect(desktopRect.height).toBeGreaterThan(20);
      expect(desktopRect.top).toBeGreaterThanOrEqual(compassRect.bottom + 8);
      expect(desktopRect.left).toBeGreaterThanOrEqual(0);
      expect(desktopRect.right).toBeLessThanOrEqual(1440);
      expect(Number(getComputedStyle(msg).zIndex)).toBeGreaterThanOrEqual(25);

      // 2. Mobile 390x844: constrained cleanly inside viewport margins.
      await page.viewport(390, 844);
      const mobileRect = msg.getBoundingClientRect();
      expect(mobileRect.left).toBeGreaterThanOrEqual(8);
      expect(mobileRect.right).toBeLessThanOrEqual(382);
      expect(mobileRect.top).toBeGreaterThanOrEqual(64);

      // 3. Clean View hides `#boot-message` across all 3 canonical hooks.
      await page.viewport(1440, 900);
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(msg).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');

      document.body.classList.add('aw-clean');
      expect(getComputedStyle(msg).display).toBe('none');
      document.body.classList.remove('aw-clean');

      uiRoot.classList.add('aw-clean');
      expect(getComputedStyle(msg).display).toBe('none');
      uiRoot.classList.remove('aw-clean');
      expect(getComputedStyle(msg).display).not.toBe('none');
    } finally {
      document.documentElement.classList.remove('aw-clean');
      document.body.classList.remove('aw-clean');
      msg.remove();
      uiRoot.remove();
      styleEl.remove();
    }
  });
});
