import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import type { App, LiveViewPose } from '../app.ts';
import { attachHabitatTelemetry } from './boot.ts';
import { HABITAT_WEATHER_EVENT } from './model.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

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
      generator: 'oneill-banded-v1',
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
  it('mounts zero-overlap pill & expandable telemetry strip, renders v2 generator/strip/solar/weather rows, copies Markdown card with WCAG AA contrast, and cleans up', async () => {
    const copied: string[] = [];
    const ctrl = attachHabitatTelemetry(makeCylinderApp(), {
      sampleMs: 0,
      readDayFraction: () => 0.75,
      copyText: (text) => {
        copied.push(text);
        return true;
      },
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

    // v2 Generator, Option B Strip Sensor, Solar Clock & live Weather Telemetry
    const genBadge = strip?.querySelector<HTMLElement>('[data-ht-badge="generator"]');
    const stripBadge = strip?.querySelector<HTMLElement>('[data-ht-badge="strip"]');
    const solarVal = strip?.querySelector<HTMLElement>('[data-ht-val="solar"]');
    const weatherVal = strip?.querySelector<HTMLElement>('[data-ht-val="weather"]');
    expect(genBadge?.textContent).toContain('oneill-banded-v1');
    expect(genBadge?.textContent).toContain("O'Neill Option B (3L+3W)");
    expect(stripBadge?.hidden).toBe(false);
    expect(stripBadge?.textContent).toBe('Window Strip 1/3');
    expect(solarVal?.textContent).toBe('18:00 LT · Twilight');
    expect(weatherVal?.textContent).toContain('Standby');

    // Dispatch live arcward:weather event on window -> updates weather row immediately
    window.dispatchEvent(
      new CustomEvent(HABITAT_WEATHER_EVENT, {
        detail: {
          precipKind: 'rain',
          precipRate: 0.65,
          windSpeedMps: 12.4,
          severity: 'advisory',
        },
      }),
    );
    expect(weatherVal?.textContent).toBe('Rain · 12.4 m/s · Advisory');

    // v3 World Generator & Atmosphere Profile row + Option B Seam Proximity
    const genProfileVal = strip?.querySelector<HTMLElement>('[data-ht-val="generator-profile"]');
    const atmoVal = strip?.querySelector<HTMLElement>('[data-ht-val="atmosphere"]');
    const seamRow = strip?.querySelector<HTMLElement>('[data-ht-row="seam"]');
    const seamVal = strip?.querySelector<HTMLElement>('[data-ht-val="seam-proximity"]');
    expect(genProfileVal?.textContent).toBe("O'Neill Banded 3+3 · 1.00g₀ → 0.50g");
    expect(atmoVal?.textContent).toBe('Breathable (1.00 atm)');
    expect(seamRow?.hidden).toBe(false);
    expect(seamVal?.textContent).toBe('1.09 km to Land/Window seam');

    // WCAG 2.2 AA contrast (>= 4.5:1) on pill, Option B badge, Copy Physics Card & Copy Telemetry Snapshot buttons
    const copyBtn = strip?.querySelector<HTMLButtonElement>('button[data-action="copy-card"]');
    const copySnapBtn = strip?.querySelector<HTMLButtonElement>(
      'button[data-action="copy-snapshot"]',
    );
    expect(copyBtn).toBeTruthy();
    expect(copySnapBtn).toBeTruthy();
    for (const el of [pill, genBadge, stripBadge, copyBtn, copySnapBtn]) {
      if (el) {
        const st = getComputedStyle(el);
        expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }
    }

    // 1-click Copy Physics Card copies Markdown summary and announces via aria-live="polite"
    copyBtn?.click();
    await Promise.resolve();
    expect(copied.length).toBe(1);
    expect(copied[0]).toContain('island-three');
    expect(copied[0]).toContain('`oneill-banded-v1`');
    expect(copied[0]).toContain('18:00 LT (Twilight)');
    expect(copied[0]).toContain('Rain · 12.4 m/s · Advisory');
    expect(strip?.querySelector('.aw-ht-status')?.textContent).toContain('Copied physics card');

    // 1-click Copy Telemetry Snapshot copies structured snapshot and updates aria-live="polite" status
    copySnapBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copied.length).toBe(2);
    expect(copied[1]).toContain('Arcward Telemetry Snapshot — island-three');
    expect(copied[1]).toContain("O'Neill Banded 3+3 (oneill-banded-v1)");
    expect(copied[1]).toContain('g0=1.00g -> g(h)=0.50g');
    expect(copied[1]).toContain('1.09 km to nearest seam');
    expect(strip?.querySelector('.aw-ht-status')?.textContent).toContain(
      'Copied telemetry snapshot',
    );

    // Capture-phase Escape respects open <dialog open>, then collapses strip cleanly once closed
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.appendChild(dlg);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(ctrl.expanded).toBe(true);
    dlg.remove();

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(ctrl.expanded).toBe(false);
    expect(strip?.hidden).toBe(true);

    // Default standalone placement (`top: 64px`) shifts cleanly to `top: 108px` when `.aw-oneill-pill`
    // or `.aw-first-light` occupies the `64..102px` top-center lane.
    if (root) {
      expect(getComputedStyle(root).top).toBe('64px');
      const oneillPill = document.createElement('div');
      oneillPill.className = 'aw-oneill-pill';
      document.body.appendChild(oneillPill);
      expect(getComputedStyle(root).top).toBe('108px');
      oneillPill.remove();

      const firstLight = document.createElement('div');
      firstLight.className = 'aw-first-light';
      document.body.appendChild(firstLight);
      expect(getComputedStyle(root).top).toBe('108px');
      firstLight.remove();
    }

    // Idempotent teardown removes DOM & ref-counted <style>
    ctrl.stop();
    ctrl.stop();
    expect(document.querySelector('[data-panel="habitat-telemetry"]')).toBeNull();
    expect(document.querySelector('style[data-aw-habitat-telemetry-style]')).toBeNull();

    // Open Ring hides Option B Seam Proximity row cleanly while showing generator & Airless Vacuum state
    const baseOpenSpec = makeCylinderApp().spec as RingSpec;
    const openApp = {
      spec: {
        ...baseOpenSpec,
        ends: 'rim',
        bands: 0,
        generator: 'salt-flats-v1',
        atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
      } as RingSpec,
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 100, u: 0, h: 40 }, look: [0, 0] }),
      onRingChange: () => () => {},
    } as unknown as App;
    const openCtrl = attachHabitatTelemetry(openApp, { sampleMs: 0 });
    openCtrl.setExpanded(true);
    expect(document.querySelector<HTMLElement>('[data-ht-row="seam"]')?.hidden).toBe(true);
    expect(
      document.querySelector<HTMLElement>('[data-ht-val="generator-profile"]')?.textContent,
    ).toBe('Salar Salt Flats · 1.00g₀ → 1.00g');
    expect(document.querySelector<HTMLElement>('[data-ht-val="atmosphere"]')?.textContent).toBe(
      'Airless Vacuum (0.00 atm)',
    );
    openCtrl.stop();
  });
});
