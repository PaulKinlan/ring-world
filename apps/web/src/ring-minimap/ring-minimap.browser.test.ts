// Real Chromium DOM, SVG diagram, WCAG 2.2 AA contrast & lifecycle tests for `?flags=ring-minimap` (#3377).
import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachRingMinimap, type RingMinimapController } from './boot.ts';
import { RING_MINIMAP_FLAG } from './diagram.ts';

function parseRgb(raw: string): [number, number, number, number] {
  const m = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/i);
  if (!m) return [0, 0, 0, 1];
  return [
    Number(m[1] ?? 0),
    Number(m[2] ?? 0),
    Number(m[3] ?? 0),
    m[4] !== undefined ? Number(m[4]) : 1,
  ];
}

function relativeLuminance(r: number, g: number, b: number): number {
  const ch = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (ch[0] ?? 0) + 0.7152 * (ch[1] ?? 0) + 0.0722 * (ch[2] ?? 0);
}

function contrastRatio(
  fgRaw: string,
  bgRaw: string,
  backdrop: [number, number, number] = [255, 255, 255],
): number {
  const [fr, fg, fb] = parseRgb(fgRaw);
  const [br, bg, bb, ba] = parseRgb(bgRaw);
  const cr = br * ba + backdrop[0] * (1 - ba);
  const cg = bg * ba + backdrop[1] * (1 - ba);
  const cb = bb * ba + backdrop[2] * (1 - ba);
  const l1 = relativeLuminance(fr, fg, fb);
  const l2 = relativeLuminance(cr, cg, cb);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('ring-minimap browser UI', () => {
  let activeCtrl: RingMinimapController | null = null;

  afterEach(() => {
    activeCtrl?.stop();
    activeCtrl = null;
    document.documentElement.classList.remove('aw-clean');
    for (const el of document.querySelectorAll('.aw-ui, dialog')) el.remove();
  });

  it('renders Orbital & O’Neill 3+3 SVG cross-sections, radial 0g dot, WCAG 2.2 AA contrast, Escape & clean teardown', () => {
    const { spec: baseSpec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
    let currentSpec: RingSpec = { ...baseSpec, ends: 'rim' };
    let currentPos = { ts0: 0, s: 0, u: 0, h: 25 };
    let currentLook: readonly [number, number] | undefined = [0, 0];
    const ringCbs = new Set<(update: { spec: RingSpec }) => void>();

    const app = {
      get spec() {
        return currentSpec;
      },
      address: { ring: 'amber-hollow', overrides: {}, flags: [RING_MINIMAP_FLAG] },
      flags: [RING_MINIMAP_FLAG],
      readLiveView: () => ({ tick: 1, pos: currentPos, look: currentLook }),
      readCurrentView: () => ({
        pos: currentPos,
        look: currentLook,
        timeS: 0,
        mode: 'fly' as const,
      }),
      onRingChange(cb: (update: { spec: RingSpec }) => void) {
        ringCbs.add(cb);
        return () => ringCbs.delete(cb);
      },
    } as unknown as App;

    activeCtrl = attachRingMinimap(app, { doc: document, win: window, refreshMs: 10000 });

    const root = document.querySelector<HTMLElement>('.aw-rm-root');
    const trigger = document.querySelector<HTMLButtonElement>('.aw-rm-trigger');
    const card = document.querySelector<HTMLElement>('.aw-rm-card');
    expect(root).not.toBeNull();
    expect(card?.hidden).toBe(false);

    // Zero-overlap placement left of PERFORMANCE & below first-light (`top: 112px; right: 372px`).
    if (root) {
      const cs = getComputedStyle(root);
      expect(cs.position).toBe('fixed');
      expect(cs.top).toBe('112px');
      expect(cs.right).toBe('372px');
    }

    // Open Ringworld renders 24 orbital daylight/terminator/night arc segments and hides O'Neill guides.
    expect(document.querySelectorAll('[data-layer="arcs"] path[data-zone]').length).toBe(24);
    const halfGRing = document.querySelector('[data-guide="half-g-ring"]');
    const radialTether = document.querySelector('[data-marker="radial-tether"]');
    const activeStrip = document.querySelector('[data-marker="active-strip"]');
    const stripTicks = document.querySelector('[data-layer="strip-ticks"]');
    const headingCone = document.querySelector('[data-marker="heading-cone"]');
    const optionBLegend = document.querySelector<HTMLElement>('[data-minimap-legend="option-b"]');
    const genCaption = document.querySelector<HTMLElement>('[data-minimap-caption="generator"]');
    const altCaption = document.querySelector<HTMLElement>('[data-minimap-caption="altitude"]');
    expect(halfGRing ? getComputedStyle(halfGRing).display : '').toBe('none');
    expect(radialTether ? getComputedStyle(radialTether).display : '').toBe('none');
    expect(activeStrip ? getComputedStyle(activeStrip).display : '').toBe('none');
    expect(stripTicks ? getComputedStyle(stripTicks).display : '').toBe('none');
    expect(optionBLegend?.hidden).toBe(true);
    expect(genCaption?.textContent).toBe(baseSpec.generator ?? 'ring-v1');
    expect(altCaption?.textContent).toBe('25 m AGL');

    // Live heading cone wedge is visible and rotates dynamically with camera yaw.
    expect(headingCone ? getComputedStyle(headingCone).display : '').not.toBe('none');
    const conePath0 = headingCone?.getAttribute('d') ?? '';
    expect(headingCone?.getAttribute('data-heading-deg')).toBe('0');
    currentLook = [Math.PI / 2, 0];
    activeCtrl.refresh();
    expect(headingCone?.getAttribute('data-heading-deg')).toBe('90');
    expect(headingCone?.getAttribute('d')).not.toBe(conePath0);

    // Switch live to O'Neill Option B (`bands: 6`) and climb to 0g axis (`h = R`).
    currentSpec = {
      ...baseSpec,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      gravityG: 1,
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
    };
    currentPos = { ts0: 0, s: 5120, u: 8000, h: 3200 };
    for (const cb of ringCbs) cb({ spec: currentSpec });

    // Verify 3 land strips + 3 window strips + glass mullions + 6 seam ticks + active strip + legend + footer caption.
    expect(document.querySelectorAll('[data-strip="land"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip="window"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip-glass="window"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip-tick]').length).toBe(6);
    expect(halfGRing ? getComputedStyle(halfGRing).display : '').not.toBe('none');
    expect(radialTether ? getComputedStyle(radialTether).display : '').not.toBe('none');
    expect(activeStrip ? getComputedStyle(activeStrip).display : '').not.toBe('none');
    expect(activeStrip?.getAttribute('data-active-kind')).toBe('window');
    expect(optionBLegend?.hidden).toBe(false);
    expect(genCaption?.textContent).toBe('oneill-banded-v1');
    expect(altCaption?.textContent).toBe('3.20 km · 0.00g');

    // Player dot sits at exact 0g center axis (80.00, 80.00).
    const dot = document.querySelector('[data-marker="player-dot"]');
    expect(dot?.getAttribute('cx')).toBe('80.00');
    expect(dot?.getAttribute('cy')).toBe('80.00');

    // Odd Option B spec (`bands: 3`) on Land 1/3 renders identical 3+3 strips & next-window caption.
    currentSpec = { ...currentSpec, bands: 3 };
    currentPos = { ts0: 0, s: (20480 * 1) / 12, u: 0, h: 1600 };
    for (const cb of ringCbs) cb({ spec: currentSpec });
    expect(document.querySelectorAll('[data-strip="land"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip="window"]').length).toBe(3);
    expect(activeStrip?.getAttribute('data-active-kind')).toBe('land');
    expect(altCaption?.textContent).toBe('1.60 km · 0.50g');
    const nextWindowEl = document.querySelector<HTMLElement>(
      '[data-minimap-caption="next-window"]',
    );
    expect(nextWindowEl?.textContent).toBe('Next Window 1.7 km');

    // Missing heading yaw hides heading cone cleanly (`display: none` + `hidden`).
    currentLook = undefined;
    activeCtrl.refresh();
    expect(headingCone?.hasAttribute('hidden')).toBe(true);
    expect(headingCone ? getComputedStyle(headingCone).display : '').toBe('none');
    currentLook = [0, 0];
    activeCtrl.refresh();

    // WCAG 2.2 AA contrast >= 4.5:1 over pure white sky backdrop across trigger, title, readout & v2 captions.
    if (trigger && card) {
      const trigCs = getComputedStyle(trigger);
      expect(contrastRatio(trigCs.color, trigCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      const cardCs = getComputedStyle(card);
      for (const sel of [
        '.aw-rm-title',
        '.aw-rm-readout',
        '.aw-rm-sub',
        '.aw-rm-next-window',
        '.aw-rm-alt',
      ]) {
        const el = card.querySelector<HTMLElement>(sel);
        if (el) {
          expect(
            contrastRatio(getComputedStyle(el).color, cardCs.backgroundColor),
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      if (genCaption) {
        const genCs = getComputedStyle(genCaption);
        expect(contrastRatio(genCs.color, genCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Capture-phase Escape yields to <dialog open>, then collapses minimap & restores focus.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.appendChild(dlg);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(activeCtrl.open).toBe(true);
    dlg.remove();

    const bubbleBlocker = (ev: KeyboardEvent) => ev.preventDefault();
    window.addEventListener('keydown', bubbleBlocker);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    } finally {
      window.removeEventListener('keydown', bubbleBlocker);
    }
    expect(activeCtrl.open).toBe(false);
    expect(card?.hidden).toBe(true);
    expect(document.activeElement).toBe(trigger);

    // Forced-colors CSSOM rules cover trigger button, :hover, :focus-visible, card & bar marker (#2946).
    const styleEl = document.getElementById('aw-ring-minimap-style') as HTMLStyleElement | null;
    const forcedRule = Array.from(styleEl?.sheet?.cssRules ?? []).find(
      (r): r is CSSMediaRule =>
        typeof CSSMediaRule !== 'undefined' &&
        r instanceof CSSMediaRule &&
        r.conditionText.includes('forced-colors: active'),
    );
    expect(forcedRule).toBeDefined();
    const forcedCss = Array.from(forcedRule?.cssRules ?? [])
      .map((r) => r.cssText)
      .join('\n');
    const forcedCssLower = forcedCss.toLowerCase();
    expect(forcedCss).toContain('.aw-rm-trigger:hover');
    expect(forcedCss).toContain('.aw-rm-trigger:focus-visible');
    expect(forcedCss).toContain('.aw-rm-card');
    expect(forcedCss).toContain('.aw-rm-bar-marker');
    expect(forcedCssLower).toContain('buttonface');
    expect(forcedCssLower).toContain('buttontext');
    expect(forcedCssLower).toContain('canvastext');
    expect(forcedCssLower).toContain('highlight');

    // Clean View (`body:has(.aw-ui.aw-clean)`) hides widget cleanly.
    const hud = document.createElement('div');
    hud.className = 'aw-ui aw-clean';
    document.body.appendChild(hud);
    if (root) expect(getComputedStyle(root).display).toBe('none');
    hud.remove();

    // Full idempotent stop().
    activeCtrl.stop();
    activeCtrl.stop();
    expect(document.querySelector('.aw-rm-root')).toBeNull();
    expect(document.getElementById('aw-ring-minimap-style')).toBeNull();
  });
});
