// Real Chromium regression test for `#3055` (`?flags=flight-trials`):
// Verifies `.aw-trials-root` sits at `top: 60px` standalone and yields cleanly to `top: 108px`
// with zero bounding-box overlap when `.aw-oneill-pill` or `.aw-first-light` occupies `64..102px`.
import { describe, expect, it } from 'vitest';
import { createFlightTrialsUi } from './ui.ts';

describe('flight-trials HUD overlap guard (Chromium, #3055)', () => {
  it('shifts .aw-trials-root from 60px to 108px with zero bounding-box overlap beneath .aw-oneill-pill and .aw-first-light', () => {
    const ui = createFlightTrialsUi(document, {
      onToggleOpen: () => {},
      onSelectCourse: () => {},
      onStartCourse: () => {},
      onResetRun: () => {},
    });

    const oneillPill = document.createElement('div');
    const firstLight = document.createElement('div');
    try {
      const root = document.querySelector<HTMLElement>('.aw-trials-root');
      expect(root).not.toBeNull();
      if (!root) throw new Error('expected .aw-trials-root');

      // Standalone placement stays at `top: 60px`.
      expect(getComputedStyle(root).top).toBe('60px');

      // Visible `.aw-oneill-pill` (`top: 64px; height: 36px`) yields `.aw-trials-root` to `108px` with zero overlap.
      oneillPill.className = 'aw-oneill-pill';
      oneillPill.style.position = 'fixed';
      oneillPill.style.top = '64px';
      oneillPill.style.left = '50%';
      oneillPill.style.transform = 'translateX(-50%)';
      oneillPill.style.width = '394px';
      oneillPill.style.height = '36px';
      document.body.appendChild(oneillPill);

      expect(getComputedStyle(root).top).toBe('108px');
      const oneillRect = oneillPill.getBoundingClientRect();
      const yieldedOneillRect = root.getBoundingClientRect();
      expect(yieldedOneillRect.top).toBeGreaterThanOrEqual(oneillRect.bottom);

      // Hidden `.aw-oneill-pill` restores standalone `top: 60px`.
      oneillPill.hidden = true;
      expect(getComputedStyle(root).top).toBe('60px');
      oneillPill.remove();

      // Visible `.aw-first-light` (`top: 64px; height: 38px`) yields `.aw-trials-root` to `108px` with zero overlap.
      firstLight.className = 'aw-first-light';
      firstLight.style.position = 'fixed';
      firstLight.style.top = '64px';
      firstLight.style.left = '50%';
      firstLight.style.transform = 'translateX(-50%)';
      firstLight.style.width = '394px';
      firstLight.style.height = '38px';
      document.body.appendChild(firstLight);

      expect(getComputedStyle(root).top).toBe('108px');
      const firstLightRect = firstLight.getBoundingClientRect();
      const yieldedFirstRect = root.getBoundingClientRect();
      expect(yieldedFirstRect.top).toBeGreaterThanOrEqual(firstLightRect.bottom);

      firstLight.remove();
      expect(getComputedStyle(root).top).toBe('60px');

      // Clean View hides `.aw-trials-root` cleanly.
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(root).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');
    } finally {
      oneillPill.remove();
      firstLight.remove();
      document.documentElement.classList.remove('aw-clean');
      ui.dispose();
    }

    expect(document.querySelector('.aw-trials-root')).toBeNull();
  });
});
