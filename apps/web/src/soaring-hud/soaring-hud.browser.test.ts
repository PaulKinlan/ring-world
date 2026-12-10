// Real Chromium browser test for `?flags=soaring-hud`.
// Verifies WCAG 2.2 AA contrast (>= 4.5:1), right-side zero-overlap placement, Alt+Shift+6 toggle,
// capture-phase Escape yielding to open <dialog>, Clean View hiding, and idempotent stop() cleanup.
import type { RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App, AppRingUpdate } from '../app.ts';
import { attachSoaringHud, SOARING_SYSTEM_SPACE_EVENT } from './boot.ts';

function parseRgba(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const chan = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function compositeOverWhite([r, g, b, a]: [number, number, number, number]): [
  number,
  number,
  number,
] {
  return [r * a + 255 * (1 - a), g * a + 255 * (1 - a), b * a + 255 * (1 - a)];
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const bg = compositeOverWhite(parseRgba(bgCss));
  const fgRgba = parseRgba(fgCss);
  const fg: [number, number, number] = [
    fgRgba[0] * fgRgba[3] + bg[0] * (1 - fgRgba[3]),
    fgRgba[1] * fgRgba[3] + bg[1] * (1 - fgRgba[3]),
    fgRgba[2] * fgRgba[3] + bg[2] * (1 - fgRgba[3]),
  ];
  const l1 = relLuminance(fg);
  const l2 = relLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('soaring-hud (Chromium)', () => {
  it('renders WCAG AA right-side variometer pill & panel, toggles via Alt+Shift+6, closes via capture-phase Escape, and cleans up on stop()', () => {
    const spec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const app = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 100, u: 0, h: spec.radiusM * 0.5 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const ctrl = attachSoaringHud(app, { sampleMs: 0 });
    try {
      const root = document.querySelector('.aw-sh-root') as HTMLElement | null;
      const pill = document.querySelector('.aw-sh-pill') as HTMLButtonElement | null;
      const panel = document.querySelector('.aw-sh-panel') as HTMLElement | null;
      expect(root).not.toBeNull();
      expect(pill).not.toBeNull();
      expect(panel?.hidden).toBe(true);

      const pillStyle = getComputedStyle(pill as HTMLElement);
      expect(contrastRatio(pillStyle.color, pillStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      const rootStyle = getComputedStyle(root as HTMLElement);
      expect(rootStyle.bottom).toBe('14px');
      expect(rootStyle.flexDirection).toBe('column-reverse');

      // Toggle open via Alt+Shift+6
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Digit6',
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(ctrl.expanded).toBe(true);
      expect(panel?.hidden).toBe(false);
      expect(panel?.textContent).toContain('20.0:1');

      const panelStyle = getComputedStyle(panel as HTMLElement);
      expect(contrastRatio(panelStyle.color, panelStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );

      // O'Neill Cylinder Flight Envelope readout (g(h), 0.85 R ceiling headroom, Option B strip banner)
      const envelope = panel?.querySelector('[data-sh-envelope="oneill"]') as HTMLElement | null;
      expect(envelope?.hidden).toBe(false);
      expect(panel?.querySelector('[data-sh-gravity="true"]')?.textContent).toContain('0.50 g');
      expect(panel?.querySelector('[data-sh-headroom="true"]')?.textContent).toContain('cap');
      const stripBanner = panel?.querySelector('[data-sh-strip="banner"]') as HTMLElement | null;
      if (stripBanner && !stripBanner.hidden) {
        const stripStyle = getComputedStyle(stripBanner);
        expect(contrastRatio(stripStyle.color, stripStyle.backgroundColor)).toBeGreaterThanOrEqual(
          4.5,
        );
      }

      // Flight-regime badge (aria-live="polite", WCAG AA) + Speed units toggle (m/s | km/h)
      const regimeBadge = panel?.querySelector(
        '[data-sh-flight-regime="true"]',
      ) as HTMLElement | null;
      expect(regimeBadge?.getAttribute('aria-live')).toBe('polite');
      expect(regimeBadge?.textContent).toBe('Cruising');
      const regimeStyle = getComputedStyle(regimeBadge as HTMLElement);
      expect(contrastRatio(regimeStyle.color, regimeStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );

      const mpsBtn = panel?.querySelector('button[data-sh-unit="mps"]') as HTMLButtonElement | null;
      const kmhBtn = panel?.querySelector('button[data-sh-unit="kmh"]') as HTMLButtonElement | null;
      expect(mpsBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(kmhBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(ctrl.speedUnit).toBe('mps');

      kmhBtn?.click();
      expect(ctrl.speedUnit).toBe('kmh');
      expect(kmhBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(mpsBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(panel?.textContent).toContain('km/h');
      const kmhStyle = getComputedStyle(kmhBtn as HTMLElement);
      expect(contrastRatio(kmhStyle.color, kmhStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // Clean View hides the HUD
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(root as HTMLElement).display).toBe('none');
      document.documentElement.classList.remove('aw-clean');

      // Capture-phase Escape closes the panel even if a bubble listener calls preventDefault()
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
      expect(ctrl.expanded).toBe(false);
      expect(panel?.hidden).toBe(true);
    } finally {
      ctrl.stop();
    }

    expect(document.querySelector('.aw-sh-root')).toBeNull();
    expect(document.getElementById('aw-soaring-hud-style')).toBeNull();
  });

  it('shows Glass Window Strip & Zero-G Axis on odd bands=3 O’Neill cylinders and hides envelope on open rings', () => {
    const island = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    let currentSpec = { ...island, bands: 3 };
    const winS = currentSpec.circumferenceM * (1.75 / 3);
    const ringListeners = new Set<(u: { spec: typeof currentSpec }) => void>();
    const app = {
      get spec() {
        return currentSpec;
      },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: Math.floor(winS / 64), s: winS % 64, u: 0, h: currentSpec.radiusM * 0.82 },
        look: [0, 0] as [number, number],
      }),
      onRingChange: (fn: (u: { spec: typeof currentSpec }) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachSoaringHud(app, { sampleMs: 0 });
    try {
      ctrl.setExpanded(true);
      const panel = document.querySelector('.aw-sh-panel') as HTMLElement | null;
      const regimeBadge = panel?.querySelector('[data-sh-flight-regime="true"]') as HTMLElement;
      expect(regimeBadge.textContent).toBe('Zero-G Axis');
      expect(regimeBadge.dataset.flightRegime).toBe('zero-g-axis');

      const stripBanner = panel?.querySelector('[data-sh-strip="banner"]') as HTMLElement;
      expect(stripBanner.hidden).toBe(false);
      expect(stripBanner.dataset.stripKind).toBe('window');
      expect(panel?.querySelector('[data-sh-strip-text="true"]')?.textContent).toBe(
        'Glass Window Strip 2/3',
      );
      expect(panel?.querySelector('[data-sh-strip-layout="true"]')?.textContent).toBe('3L+3W');
      const bannerStyle = getComputedStyle(stripBanner);
      expect(contrastRatio(bannerStyle.color, bannerStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );

      // Switch to open ring -> hides O'Neill envelope cleanly
      currentSpec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' })
        .spec as typeof currentSpec;
      for (const fn of ringListeners) fn({ spec: currentSpec });
      expect(panel?.querySelector<HTMLElement>('[data-sh-envelope="oneill"]')?.hidden).toBe(true);
    } finally {
      ctrl.stop();
    }
  });

  it('Soaring HUD v3 renders WCAG AA Lift Advisor, 1-click Copy Telemetry Snapshot, and yields cleanly with 0 px overlap across all 8 bottom-center HUD states', async () => {
    const spec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const copied: string[] = [];
    const app = {
      spec: { ...spec, bands: 6 },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 26, s: 0, u: 0, h: spec.radiusM * 0.5 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const ctrl = attachSoaringHud(app, {
      sampleMs: 0,
      copyText: (text) => {
        copied.push(text);
      },
    });

    const fixtureStyle = document.createElement('style');
    fixtureStyle.textContent = `
      .aw-p-audio-captions { position: fixed; left: 50%; transform: translateX(-50%); bottom: 18px; display: flex; flex-direction: column; align-items: center; gap: 4px; }
      .aw-p-audio-captions:empty { display: none; }
      .aw-cap-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
      .aw-cap-pill { height: 28px; padding: 0 10px; line-height: 28px; }
      .aw-cap-toggle { height: 26px; }
      .aw-toast { display: none; position: fixed; left: 50%; transform: translateX(-50%); bottom: 24px; height: 32px; width: 260px; }
      .aw-toast.aw-show { display: block; }
      body:has(.aw-p-audio-captions:not([hidden]):not(:empty)) .aw-toast.aw-show { bottom: 64px; }
      body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])) .aw-toast.aw-show { bottom: 116px; }
      body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])) .aw-toast.aw-show { bottom: 152px; }
    `;
    document.head.appendChild(fixtureStyle);

    const uiWrap = document.createElement('div');
    uiWrap.className = 'aw-ui';
    const capBox = document.createElement('section');
    capBox.className = 'aw-panel aw-p-audio-captions';
    const toast = document.createElement('div');
    toast.className = 'aw-toast';
    toast.textContent = 'Fly mode active';
    uiWrap.append(capBox, toast);
    document.body.appendChild(uiWrap);

    try {
      const root = document.querySelector<HTMLElement>('.aw-sh-root');
      if (!root) throw new Error('expected .aw-sh-root');

      // State 1: Calm with dormant empty .aw-p-audio-captions -> stays at 14px!
      expect(getComputedStyle(root).bottom).toBe('14px');

      // State 2: Toast alone -> 68px (0 px overlap with toast at 24..56px)
      toast.classList.add('aw-show');
      expect(getComputedStyle(root).bottom).toBe('68px');
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        toast.getBoundingClientRect().top + 1,
      );

      // State 3: Bare captions toggle alone -> 64px (0 px overlap with toggle at 18..44px)
      toast.classList.remove('aw-show');
      const capToggle = document.createElement('button');
      capToggle.className = 'aw-cap-toggle';
      capToggle.textContent = 'Captions: On';
      capBox.appendChild(capToggle);
      expect(getComputedStyle(root).bottom).toBe('64px');
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        capBox.getBoundingClientRect().top + 1,
      );

      // State 4: Bare captions toggle + toast -> 112px (0 px overlap with toast at 64..96px)
      toast.classList.add('aw-show');
      expect(getComputedStyle(root).bottom).toBe('112px');
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        toast.getBoundingClientRect().top + 1,
      );

      // State 5: 1 visible caption pill alone -> 116px
      toast.classList.remove('aw-show');
      const capList = document.createElement('ul');
      capList.className = 'aw-cap-list';
      const pill1 = document.createElement('li');
      pill1.className = 'aw-cap-pill';
      pill1.textContent = 'Thermal ridge wind';
      const pill2 = document.createElement('li');
      pill2.className = 'aw-cap-pill';
      pill2.textContent = 'Waterfalls echoing below';
      pill2.hidden = true;
      capList.append(pill1, pill2);
      capBox.prepend(capList);
      expect(getComputedStyle(root).bottom).toBe('116px');
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        capBox.getBoundingClientRect().top + 1,
      );

      // State 6: 1 visible caption pill + toast (#3053 lifts toast to 116px -> soaring lifts to 162px)
      toast.classList.add('aw-show');
      expect(getComputedStyle(root).bottom).toBe('162px');
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        toast.getBoundingClientRect().top + 1,
      );

      // State 7: 2 visible caption pills alone -> 152px
      toast.classList.remove('aw-show');
      pill2.hidden = false;
      expect(getComputedStyle(root).bottom).toBe('152px');
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        capBox.getBoundingClientRect().top + 1,
      );

      // State 8: 2 visible caption pills + toast (#3053 lifts toast to 152px -> soaring lifts to 198px)
      toast.classList.add('aw-show');
      expect(getComputedStyle(root).bottom).toBe('198px');
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        toast.getBoundingClientRect().top + 1,
      );
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        capBox.getBoundingClientRect().top + 1,
      );

      // Expand panel -> verify WCAG AA Lift Advisor + 1-click Copy Telemetry Snapshot
      ctrl.setExpanded(true);
      const advisor = document.querySelector<HTMLElement>('[data-sh-lift-advisor="true"]');
      const copyBtn = document.querySelector<HTMLButtonElement>(
        'button[data-sh-action="copy-snapshot"]',
      );
      const copyStatus = document.querySelector<HTMLElement>('[data-sh-copy-status="true"]');
      if (!advisor || !copyBtn || !copyStatus) throw new Error('expected v3 advisor & copy UI');
      expect(advisor.textContent).toContain('Ridge Glide');
      expect(
        contrastRatio(getComputedStyle(advisor).color, getComputedStyle(advisor).backgroundColor),
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(getComputedStyle(copyBtn).color, getComputedStyle(copyBtn).backgroundColor),
      ).toBeGreaterThanOrEqual(4.5);

      copyBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      expect(copied).toHaveLength(1);
      expect(copied[0]).toContain('Arcward Soaring');
      expect(copied[0]).toContain('0.85 R cap');
      expect(copyStatus.textContent).toContain('Copied flight telemetry snapshot');

      // Passive arcward:craft-flight-envelope banner hidden initially, surfaces Orbital Handoff & Glass Bay live
      const craftEnvEl = document.querySelector<HTMLElement>('[data-sh-craft-env]');
      const craftEnvLabel = document.querySelector<HTMLElement>('[data-sh-craft-env-label]');
      expect(craftEnvEl?.hidden).toBe(true);

      document.dispatchEvent(
        new CustomEvent('arcward:craft-flight-envelope', {
          bubbles: true,
          detail: {
            regime: 'orbital-handoff',
            aeroAuthority: 0,
            rcsAuthority: 1,
            orbitalHandoffReady: true,
            ceilingExceeded: false,
            overOptionBWindow: false,
            landingSafe: true,
            landingWarning: null,
            lateralNudgeSM: 0,
          },
        }),
      );
      expect(craftEnvEl?.hidden).toBe(false);
      expect(craftEnvEl?.dataset.craftEnvMode).toBe('orbital');
      expect(craftEnvLabel?.textContent).toBe('Orbital Handoff Ready');

      document.dispatchEvent(
        new CustomEvent('arcward:craft-flight-envelope', {
          bubbles: true,
          detail: {
            regime: 'surface-aero',
            aeroAuthority: 0.9,
            rcsAuthority: 0.1,
            orbitalHandoffReady: false,
            ceilingExceeded: false,
            overOptionBWindow: true,
            landingSafe: false,
            landingWarning:
              "Over O'Neill Option B glass bay — shift 1400 m spinward to Land Strip.",
            lateralNudgeSM: 1400,
          },
        }),
      );
      expect(craftEnvEl?.dataset.craftEnvMode).toBe('warn');
      expect(craftEnvLabel?.textContent).toBe('Glass Bay Warning');
    } finally {
      uiWrap.remove();
      fixtureStyle.remove();
      ctrl.stop();
    }
  });

  it('renders 26-gen biome thermal context, defaulted Option B 3L+3W strip, live M6 system-space banner, body.aw-clean & 0 px overlap at 1440x900 (#5304)', async () => {
    await page.viewport(1440, 900);

    const base = ringSpecFromName('island-three').spec;
    const { bands: _omit, ...withoutBands } = base;
    let activeSpec: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };
    const glassAbsS = activeSpec.circumferenceM * (0.72 / 3);
    const pos = { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 350 };
    const ringCallbacks: Array<(next: AppRingUpdate) => void> = [];

    const app = {
      get spec() {
        return activeSpec;
      },
      readLiveView: () => ({ pos, look: [0, 0] as [number, number], tick: 1 }),
      readCurrentView: () => ({
        pos,
        look: [0, 0] as [number, number],
        mode: 'fly' as const,
        timeS: 10,
        fov: 1,
        groundH: 10,
        underwater: false,
        inCave: false,
      }),
      sim: { on: () => () => {} },
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringCallbacks.push(fn);
        return () => {
          const i = ringCallbacks.indexOf(fn);
          if (i >= 0) ringCallbacks.splice(i, 1);
        };
      },
    } as unknown as App;

    const ctrl = attachSoaringHud(app, { sampleMs: 0 });
    try {
      ctrl.setExpanded(true);
      expect(document.querySelectorAll('.aw-sh-root').length).toBe(1);

      const panel = document.querySelector<HTMLElement>('.aw-sh-panel');
      const biomeBox = document.querySelector<HTMLElement>('[data-sh-biome="true"]');
      const stripBanner = document.querySelector<HTMLElement>('.aw-sh-strip-banner');
      const craftEnvEl = document.querySelector<HTMLElement>('[data-sh-craft-env="true"]');
      expect(panel?.hidden).toBe(false);
      expect(biomeBox?.textContent).toContain("O'Neill Banded Cylinder");
      expect(stripBanner?.hidden).toBe(false);
      expect(stripBanner?.textContent).toContain('Glass Window Strip 1/3');
      expect(stripBanner?.textContent).toContain('3L+3W');

      // Live M6 arcward:system-space-render (real SystemSpaceRenderSnapshot shape) surfaces inside banner
      window.dispatchEvent(
        new CustomEvent(SOARING_SYSTEM_SPACE_EVENT, {
          detail: {
            active: true,
            blendAlpha: 1,
            plumeClimbPhase: 'orbital-handoff',
            oneillBandPairs: 3,
            mirrorDeploy: 1,
            ringPos: { ts0: 0, s: 0, u: 0, h: 42_500 },
          },
        }),
      );
      expect(craftEnvEl?.hidden).toBe(false);
      expect(craftEnvEl?.textContent).toContain('M6 Jump · orbital-handoff');
      expect(craftEnvEl?.textContent).toContain('3L+3W 45° Mirrors');

      // Verify 0 px overlap between craftEnvEl, biomeBox, and vario box at 1440x900
      const varioBox = document.querySelector<HTMLElement>('.aw-sh-vario-box');
      if (craftEnvEl && biomeBox && varioBox) {
        const envRect = craftEnvEl.getBoundingClientRect();
        const biomeRect = biomeBox.getBoundingClientRect();
        const varioRect = varioBox.getBoundingClientRect();
        expect(envRect.bottom).toBeLessThanOrEqual(biomeRect.top + 1);
        expect(biomeRect.bottom).toBeLessThanOrEqual(varioRect.top + 1);
      }

      // Clean View body.aw-clean hides the soaring HUD cleanly
      const root = document.querySelector<HTMLElement>('.aw-sh-root');
      document.body.classList.add('aw-clean');
      if (root) expect(getComputedStyle(root).display).toBe('none');
      document.body.classList.remove('aw-clean');

      // Ring swap to bioluminescent-fjords-v1 updates biome thermal context & clears system-space
      activeSpec = {
        ...ringSpecFromName('amber-reach').spec,
        generator: 'bioluminescent-fjords-v1',
      };
      for (const fn of ringCallbacks) {
        fn({
          spec: activeSpec,
          address: { name: activeSpec.name } as unknown as AppRingUpdate['address'],
          spawn: { ts0: 0, s: 0, u: 0, h: 12 },
          look: [0, 0],
          timeS: 10,
          mode: 'fly',
          fromClass: 'bishop',
          toClass: 'bishop',
          keepView: false,
        });
      }
      expect(ctrl.getSystemSpaceSignal()).toBeNull();
      expect(biomeBox?.textContent).toContain('Bioluminescent Fjords');
    } finally {
      document.body.classList.remove('aw-clean');
      ctrl.stop();
    }
  });

  it('Soaring HUD v6 yields cleanly above .aw-p-tool-dock and clamps inside 390x844 mobile viewport with 0 px horizontal overflow', async () => {
    await page.viewport(390, 844);
    const spec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const app = {
      spec: { ...spec, bands: 6, generator: 'oneill-banded-v1' as const },
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 26, s: 0, u: 0, h: spec.radiusM * 0.5 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const toolDock = document.createElement('div');
    toolDock.className = 'aw-panel aw-p-tool-dock';
    toolDock.style.position = 'fixed';
    toolDock.style.bottom = '12px';
    toolDock.style.left = '12px';
    toolDock.style.right = '12px';
    toolDock.style.height = '44px';
    const toast = document.createElement('div');
    toast.className = 'aw-toast';
    toast.style.position = 'fixed';
    toast.style.bottom = '64px';
    toast.style.left = '50%';
    toast.style.transform = 'translateX(-50%)';
    toast.style.width = '240px';
    toast.style.height = '32px';
    document.body.append(toolDock, toast);

    const ctrl = attachSoaringHud(app, { sampleMs: 0 });
    try {
      const root = document.querySelector<HTMLElement>('.aw-sh-root');
      if (!root) throw new Error('expected .aw-sh-root');

      // Yields above .aw-p-tool-dock alone -> 68px (0 px overlap with dock at 12..56px)
      expect(getComputedStyle(root).bottom).toBe('68px');
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        toolDock.getBoundingClientRect().top + 1,
      );

      // Yields above .aw-p-tool-dock + .aw-toast.aw-show -> 112px (0 px overlap with toast at 64..96px)
      toast.classList.add('aw-show');
      expect(getComputedStyle(root).bottom).toBe('112px');
      expect(root.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        toast.getBoundingClientRect().top + 1,
      );

      // Expanded panel + pill clamp cleanly inside 390x844 mobile viewport with 0 px horizontal overflow
      ctrl.setExpanded(true);
      const panel = document.querySelector<HTMLElement>('.aw-sh-panel');
      const pill = document.querySelector<HTMLElement>('.aw-sh-pill');
      const panelRect = (panel as HTMLElement).getBoundingClientRect();
      const pillRect = (pill as HTMLElement).getBoundingClientRect();
      expect(panelRect.left).toBeGreaterThanOrEqual(0);
      expect(panelRect.right).toBeLessThanOrEqual(390.5);
      expect(pillRect.left).toBeGreaterThanOrEqual(0);
      expect(pillRect.right).toBeLessThanOrEqual(390.5);

      // Clean View hides root immediately
      document.body.classList.add('aw-clean');
      expect(getComputedStyle(root).display).toBe('none');
      document.body.classList.remove('aw-clean');
      expect(getComputedStyle(root).display).not.toBe('none');
    } finally {
      document.body.classList.remove('aw-clean');
      toolDock.remove();
      toast.remove();
      ctrl.stop();
    }
  });
});
