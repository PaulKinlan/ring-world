import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import { attachHabitatTelemetry } from './boot.ts';

function makeCylinderApp(): App {
  const live: LiveViewPose = {
    tick: 1,
    pos: { ts0: 0, s: 4_500, u: 6_000, h: 1_600 },
    look: [0, 0],
  };
  return {
    spec: {
      gen: '1',
      name: 'island-three',
      seed: 0x22n,
      ringClass: 'bishop',
      ends: 'caps',
      bands: 6,
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      rimWallHeightM: 3_200,
      gravityG: 1.0,
      spinMps: 177.1,
      rotationS: 113,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [1, 1, 1],
        angularRadiusRad: 0.0046,
      },
      light: {
        kind: 'squares',
        plates: { count: 8, plateRadiusM: 1e6, angularLength: 0.25, periodS: 86_400, phase: 0 },
      },
      oceanFraction: 0.4,
      atmosphere: { density: 1, tintRGB: [0.6, 0.8, 1], haze: 0.2 },
      condition: 'pristine',
    } as RingSpec,
    readLiveView: () => live,
    onRingChange: () => () => {},
  } as unknown as App;
}

describe('habitat-telemetry HUD (browser)', () => {
  it('mounts zero-overlap pill & expandable telemetry strip, toggles via Alt+Shift+Y & capture Escape, shows microgravity meter, and cleans up', () => {
    const ctrl = attachHabitatTelemetry(makeCylinderApp(), {
      sampleMs: 0,
    });

    const root = document.querySelector<HTMLElement>('[data-panel="habitat-telemetry"]');
    const pill = root?.querySelector<HTMLButtonElement>('.aw-ht-pill');
    const strip = root?.querySelector<HTMLDivElement>('.aw-ht-strip');
    const meter = root?.querySelector<HTMLDivElement>('[role="progressbar"]');
    expect(root).toBeTruthy();
    expect(pill?.textContent).toContain('0.50g');
    expect(pill?.textContent).toContain('Win 1/3');
    expect(strip?.hidden).toBe(true);
    expect(meter?.getAttribute('aria-valuenow')).toBe('50');

    // Bare KeyY and Shift+Y do NOT open; Alt+Shift+Y expands strip
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyY', bubbles: true }));
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyY', shiftKey: true, bubbles: true }),
    );
    expect(ctrl.expanded).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyY', altKey: true, shiftKey: true, bubbles: true }),
    );
    expect(ctrl.expanded).toBe(true);
    expect(strip?.hidden).toBe(false);

    // Capture-phase Escape collapses strip cleanly
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(ctrl.expanded).toBe(false);
    expect(strip?.hidden).toBe(true);

    // Idempotent teardown removes DOM & ref-counted <style>
    ctrl.stop();
    ctrl.stop();
    expect(document.querySelector('[data-panel="habitat-telemetry"]')).toBeNull();
    expect(document.querySelector('style[data-aw-habitat-telemetry-style]')).toBeNull();
  });
});
