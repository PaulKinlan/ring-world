import type { RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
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
    await page.viewport(1440, 900);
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

  it('v4: yields across 3 top-center tiers (108 -> 152 -> 196px) with 0 px overlap vs live 4-panel top-right & Compass, clamps cleanly on 390x844 mobile & hides in body.aw-clean', async () => {
    await page.viewport(1440, 900);
    const baseSpec = makeCylinderApp().spec as RingSpec;
    const defaultedOptionBApp = {
      spec: {
        ...baseSpec,
        bands: undefined,
        generator: 'oneill-banded-v1',
      } as RingSpec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 4_500, u: 6_000, h: 1_600 },
        look: [0, 0],
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachHabitatTelemetry(defaultedOptionBApp, { sampleMs: 0 });
    const root = document.querySelector<HTMLElement>('[data-panel="habitat-telemetry"]');
    const pill = root?.querySelector<HTMLButtonElement>('.aw-ht-pill');
    const strip = root?.querySelector<HTMLDivElement>('.aw-ht-strip');
    expect(root).toBeTruthy();
    expect(pill).toBeTruthy();
    expect(strip).toBeTruthy();
    if (!root || !pill || !strip) {
      ctrl.stop();
      throw new Error('Expected habitat telemetry root, pill, and strip');
    }
    expect(pill.textContent).toContain('Win 1/3');

    // Mount live bare-/ top-right 4-panel cluster + Compass + top-center pills
    const fixtures: HTMLElement[] = [];
    const mountFixed = (cls: string, style: Partial<CSSStyleDeclaration>): HTMLElement => {
      const el = document.createElement('div');
      el.className = cls;
      el.style.position = 'fixed';
      Object.assign(el.style, style);
      document.body.appendChild(el);
      fixtures.push(el);
      return el;
    };

    try {
      const share = mountFixed('aw-panel aw-p-share', {
        top: '12px',
        right: '12px',
        width: '340px',
        height: '44px',
      });
      const help = mountFixed('aw-panel aw-p-help', {
        top: '12px',
        right: '360px',
        width: '68px',
        height: '40px',
      });
      const options = mountFixed('aw-panel aw-p-options', {
        top: '12px',
        right: '436px',
        width: '88px',
        height: '40px',
      });
      const compass = mountFixed('aw-panel aw-p-compass', {
        top: '12px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '280px',
        height: '44px',
      });

      const assertNoOverlap = (a: DOMRect, b: DOMRect): void => {
        const horiz = a.left < b.right && a.right > b.left;
        const vert = a.top < b.bottom && a.bottom > b.top;
        expect(horiz && vert).toBe(false);
      };

      // Tier 0 (standalone): top 64px, 0 px overlap vs Compass & top-right cluster
      expect(getComputedStyle(root).top).toBe('64px');
      const r0 = root.getBoundingClientRect();
      for (const f of [share, help, options, compass]) {
        assertNoOverlap(r0, f.getBoundingClientRect());
      }

      // Tier 1: .aw-live-presence -> 108px
      const presence = mountFixed('aw-live-presence', {
        top: '64px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '200px',
        height: '36px',
      });
      expect(getComputedStyle(root).top).toBe('108px');
      assertNoOverlap(root.getBoundingClientRect(), presence.getBoundingClientRect());

      // Tier 2: .aw-live-presence + .aw-oneill-pill -> 152px
      const oneill = mountFixed('aw-oneill-pill', {
        top: '108px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '220px',
        height: '36px',
      });
      expect(getComputedStyle(root).top).toBe('152px');
      assertNoOverlap(root.getBoundingClientRect(), oneill.getBoundingClientRect());

      // Tier 3: + .aw-mcpc-trigger -> 196px
      const mcpc = mountFixed('aw-mcpc-trigger', {
        top: '152px',
        left: '50%',
        transform: 'translateX(-50%)',
        width: '180px',
        height: '36px',
      });
      expect(getComputedStyle(root).top).toBe('196px');
      assertNoOverlap(root.getBoundingClientRect(), mcpc.getBoundingClientRect());

      // Remove top-center stack for 390x844 mobile viewport clamp test
      presence.remove();
      oneill.remove();
      mcpc.remove();

      await page.viewport(390, 844);
      ctrl.setExpanded(true);
      const pillRect = pill.getBoundingClientRect();
      const stripRect = strip.getBoundingClientRect();
      expect(pillRect.left).toBeGreaterThanOrEqual(0);
      expect(pillRect.right).toBeLessThanOrEqual(390);
      expect(pillRect.height).toBeGreaterThanOrEqual(32);
      expect(stripRect.left).toBeGreaterThanOrEqual(0);
      expect(stripRect.right).toBeLessThanOrEqual(390);

      // body.aw-clean hides telemetry root cleanly and blocks Alt+Shift+Y
      ctrl.setExpanded(false);
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(root).display).toBe('none');
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyY', altKey: true, shiftKey: true, bubbles: true }),
      );
      expect(ctrl.expanded).toBe(false);
    } finally {
      document.body.classList.remove('aw-clean');
      for (const f of fixtures) f.remove();
      ctrl.stop();
      await page.viewport(1440, 900);
    }
  });
});
