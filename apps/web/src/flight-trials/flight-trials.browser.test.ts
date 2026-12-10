// Real Chromium regression test for `#3055` (`?flags=flight-trials`):
// Verifies `.aw-trials-root` sits at `top: 60px` standalone and yields cleanly to `top: 108px`
// with zero bounding-box overlap when `.aw-oneill-pill` or `.aw-first-light` occupies `64..102px`.
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { CURATED_FLIGHT_COURSES, gateProgressAndBearing, resolveCourseGates } from './courses.ts';
import { createTrialRunState } from './timer.ts';
import { createFlightTrialsUi, FLIGHT_TRIALS_STYLE_ID } from './ui.ts';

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

      // Clean View hides `.aw-trials-root` cleanly for both html.aw-clean and body.aw-clean.
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(root).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(root).display).toBe('none');
      document.body.classList.remove('aw-clean');
    } finally {
      oneillPill.remove();
      firstLight.remove();
      document.documentElement.classList.remove('aw-clean');
      document.body.classList.remove('aw-clean');
      ui.dispose();
    }

    expect(document.querySelector('.aw-trials-root')).toBeNull();
    expect(document.getElementById(FLIGHT_TRIALS_STYLE_ID)).toBeNull();
  });

  it('v2: fits 390x844 mobile viewport with 0px horizontal overflow, >= 36px touch targets, dynamic audio-caption max-height yield, and ref-counted style', async () => {
    await page.viewport(390, 844);
    const bishop = ringSpecFromName('amber-reach', presets.bishop).spec;
    const course = CURATED_FLIGHT_COURSES[0];
    if (!course) throw new Error('expected first course');
    const gates = resolveCourseGates(course, bishop);
    const firstGate = gates[0];
    if (!firstGate) throw new Error('expected first gate');
    const run = createTrialRunState(course.id);

    const ui1 = createFlightTrialsUi(document, {
      onToggleOpen: () => {},
      onSelectCourse: () => {},
      onStartCourse: () => {},
      onResetRun: () => {},
    });
    const ui2 = createFlightTrialsUi(document, {
      onToggleOpen: () => {},
      onSelectCourse: () => {},
      onStartCourse: () => {},
      onResetRun: () => {},
    });
    const fakeCaptions = document.createElement('div');
    fakeCaptions.className = 'aw-p-audio-captions';
    try {
      expect(document.querySelectorAll(`#${FLIGHT_TRIALS_STYLE_ID}`).length).toBe(1);
      ui1.sync({
        open: true,
        course,
        gates,
        run,
        gateTelemetry: gateProgressAndBearing(firstGate.pos, firstGate, bishop),
        pb: undefined,
      });

      const drawer = document.querySelector<HTMLElement>('.aw-trials-drawer');
      expect(drawer).not.toBeNull();
      if (!drawer) throw new Error('expected .aw-trials-drawer');
      const rect = drawer.getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(390.5);
      expect(drawer.scrollWidth).toBeLessThanOrEqual(drawer.clientWidth + 1);

      const btn = drawer.querySelector<HTMLButtonElement>('.aw-trials-btn');
      expect(btn?.getBoundingClientRect().height ?? 0).toBeGreaterThanOrEqual(36);

      const baseMaxH = Number.parseFloat(getComputedStyle(drawer).maxHeight);
      document.body.appendChild(fakeCaptions);
      const yieldedMaxH = Number.parseFloat(getComputedStyle(drawer).maxHeight);
      expect(yieldedMaxH).toBeLessThan(baseMaxH);
    } finally {
      fakeCaptions.remove();
      ui2.dispose();
      expect(document.getElementById(FLIGHT_TRIALS_STYLE_ID)).not.toBeNull();
      ui1.dispose();
      await page.viewport(1440, 900);
    }

    expect(document.getElementById(FLIGHT_TRIALS_STYLE_ID)).toBeNull();
  });
});
