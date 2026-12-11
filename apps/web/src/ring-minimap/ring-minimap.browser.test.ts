// Real Chromium DOM, SVG diagram, WCAG 2.2 AA contrast & lifecycle tests for `?flags=ring-minimap` (#3377).
import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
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
    document.body.classList.remove('aw-clean');
    for (const el of document.querySelectorAll(
      '.aw-ui, .aw-oneill-pill, .aw-first-light, dialog, [data-rm-test-sibling]',
    )) {
      el.remove();
    }
    document.getElementById('aw-rm-yield-fixture-style')?.remove();
  });

  it('renders Orbital & O’Neill 3+3 SVG cross-sections, radial 0g dot, v3 zoom/copy/habitat readouts, HUD yield, 1440×900/820×820/390×844 4-panel clearance, WCAG 2.2 AA contrast, Escape & clean teardown', async () => {
    await page.viewport(1440, 900);
    const rectsOverlap = (a: DOMRect, b: DOMRect): boolean =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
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

    const copiedUrls: string[] = [];
    activeCtrl = attachRingMinimap(app, {
      startOpen: true,
      doc: document,
      win: window,
      refreshMs: 10000,
      copyText: async (text) => {
        copiedUrls.push(text);
      },
    });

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
    const stripShading = document.querySelector('[data-layer="strip-shading"]');
    const headingCone = document.querySelector('[data-marker="heading-cone"]');
    const optionBLegend = document.querySelector<HTMLElement>('[data-minimap-legend="option-b"]');
    const genCaption = document.querySelector<HTMLElement>('[data-minimap-caption="generator"]');
    const altCaption = document.querySelector<HTMLElement>('[data-minimap-caption="altitude"]');
    expect(halfGRing ? getComputedStyle(halfGRing).display : '').toBe('none');
    expect(radialTether ? getComputedStyle(radialTether).display : '').toBe('none');
    expect(activeStrip ? getComputedStyle(activeStrip).display : '').toBe('none');
    expect(stripTicks ? getComputedStyle(stripTicks).display : '').toBe('none');
    expect(stripShading ? getComputedStyle(stripShading).display : '').toBe('none');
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

    // Verify 3 land strips + 3 window strips + glass mullions + 6 seam ticks + v4 shaded sectors + active strip + legend + footer caption.
    expect(document.querySelectorAll('[data-strip="land"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip="window"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip-glass="window"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip-tick]').length).toBe(6);
    expect(stripShading ? getComputedStyle(stripShading).display : '').not.toBe('none');
    expect(document.querySelectorAll('[data-strip-sector="land"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip-sector="window"]').length).toBe(3);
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

    // Odd Option B spec (`bands: 3`) on Land 1/3 renders identical 3+3 strips, habitat readout & next-window caption.
    currentSpec = { ...currentSpec, bands: 3 };
    currentPos = { ts0: 0, s: (20480 * 1) / 12, u: 0, h: 1600 };
    for (const cb of ringCbs) cb({ spec: currentSpec });
    expect(document.querySelectorAll('[data-strip="land"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip="window"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip-sector="land"]').length).toBe(3);
    expect(document.querySelectorAll('[data-strip-sector="window"]').length).toBe(3);
    expect(activeStrip?.getAttribute('data-active-kind')).toBe('land');

    // v4 Live M3/M4/M5 tactical pins via bubbling document events (WeakSet dedup across doc -> win).
    const pinsSummary = document.querySelector<HTMLElement>('[data-minimap-pins-summary="true"]');
    expect(pinsSummary?.hidden).toBe(true);
    document.dispatchEvent(
      new CustomEvent('arcward:building-enclosure', {
        bubbles: true,
        detail: {
          shelterId: 'outpost-1',
          enclosureFactor: 0.92,
          hearthActive: true,
          pos: { ts0: 0, s: 1200, u: 0, h: 0 },
        },
      }),
    );
    document.dispatchEvent(
      new CustomEvent('arcward:gear-beacon-deployed', {
        bubbles: true,
        detail: { beaconId: 'b1', label: 'Camp Beacon', pos: { ts0: 0, s: 6400, u: 0, h: 400 } },
      }),
    );
    document.dispatchEvent(
      new CustomEvent('arcward:fauna-call', {
        bubbles: true,
        detail: {
          speciesId: 'sky-heron',
          callKind: 'call',
          pos: { ts0: 0, s: 11200, u: 0, h: 800 },
        },
      }),
    );
    document.dispatchEvent(
      new CustomEvent('arcward:transit-relay-repaired', {
        bubbles: true,
        detail: {
          stationId: 'relay-alpha',
          stage: 'online',
          pos: { ts0: 0, s: 16400, u: 0, h: 0 },
        },
      }),
    );
    expect(activeCtrl.tacticalPins()).toHaveLength(4);
    const pinEls = Array.from(
      document.querySelectorAll('[data-layer="tactical-pins"] [data-tactical-pin]'),
    );
    expect(pinEls.length).toBe(4);
    expect(new Set(pinEls.map((el) => el.getAttribute('data-pin-shape'))).size).toBe(4);
    expect(pinsSummary?.hidden).toBe(false);
    expect(pinsSummary?.textContent).toBe('Pins: Shelter 1 · Beacon 1 · Fauna 1 · Relay 1');
    expect(altCaption?.textContent).toBe('1.60 km · 0.50g');
    expect(
      document.querySelector<HTMLElement>('[data-minimap-caption="habitat-class"]')?.textContent,
    ).toBe("O'Neill Option B");
    expect(
      document.querySelector<HTMLElement>('[data-minimap-caption="strip-status"]')?.textContent,
    ).toContain('Land Strip');
    const nextWindowEl = document.querySelector<HTMLElement>(
      '[data-minimap-caption="next-window"]',
    );
    expect(nextWindowEl?.textContent).toBe('Next Window 1.7 km');

    // v3 Interactive Scale Zoom (`Local | Regional | Full Ring`) updates SVG viewBox & aria-pressed.
    const svgEl = document.querySelector<SVGSVGElement>('.aw-rm-svg');
    const localBtn = document.querySelector<HTMLButtonElement>('button[data-minimap-zoom="local"]');
    const regionalBtn = document.querySelector<HTMLButtonElement>(
      'button[data-minimap-zoom="regional"]',
    );
    const fullBtn = document.querySelector<HTMLButtonElement>('button[data-minimap-zoom="full"]');
    expect(svgEl?.getAttribute('viewBox')).toBe('0 0 160 160');
    localBtn?.click();
    expect(activeCtrl.zoom).toBe('local');
    expect(localBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(svgEl?.getAttribute('viewBox')).toContain('52.00 52.00');
    regionalBtn?.click();
    expect(activeCtrl.zoom).toBe('regional');
    expect(svgEl?.getAttribute('viewBox')).toContain('92.00 92.00');
    fullBtn?.click();
    expect(activeCtrl.zoom).toBe('full');
    expect(svgEl?.getAttribute('viewBox')).toBe('0 0 160 160');

    // v3 1-click Copy Position Link copies canonical deep-link URL & updates polite aria-live status.
    const copyBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="copy-position-link"]',
    );
    const copyStatus = document.querySelector<HTMLElement>('[data-minimap-copy-status="true"]');
    expect(copyBtn).not.toBeNull();
    expect(copyStatus?.getAttribute('aria-live')).toBe('polite');
    copyBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copiedUrls).toHaveLength(1);
    expect(copiedUrls[0]).toContain('ends=caps');
    expect(copiedUrls[0]).toContain('bands=6');
    expect(copiedUrls[0]).toContain('gen=oneill-banded-v1');
    expect(copyStatus?.textContent).toContain('Position link copied');

    // v3 #3088 HUD yield: yields to top 156px when BOTH .aw-oneill-pill and .aw-first-light are visible, 0 bounding-box overlap.
    const fixtureStyle = document.createElement('style');
    fixtureStyle.id = 'aw-rm-yield-fixture-style';
    fixtureStyle.textContent = `
      .aw-oneill-pill { position: fixed; top: 64px; left: 50%; transform: translateX(-50%); width: 220px; height: 36px; }
      .aw-first-light { position: fixed; top: 108px; left: 50%; transform: translateX(-50%); width: 220px; height: 38px; }
    `;
    document.head.appendChild(fixtureStyle);
    const p1 = document.createElement('div');
    p1.className = 'aw-oneill-pill';
    const p2 = document.createElement('div');
    p2.className = 'aw-first-light';
    document.body.append(p1, p2);
    if (root) {
      expect(getComputedStyle(root).top).toBe('156px');
      expect(root.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        p2.getBoundingClientRect().bottom + 4,
      );
    }
    p1.remove();
    p2.remove();
    fixtureStyle.remove();
    if (root) expect(getComputedStyle(root).top).toBe('112px');

    // v5 Responsive 1440×900, 820×820 & 390×844 mobile clearance against all 4 live `.aw-top-right` panels + Compass + captions + toast.
    const sharePanel = document.createElement('section');
    sharePanel.className = 'aw-panel aw-p-share';
    sharePanel.setAttribute('data-rm-test-sibling', 'share');
    sharePanel.style.cssText = 'position:fixed;top:12px;right:12px;width:340px;height:38px;';
    const helpPanel = document.createElement('section');
    helpPanel.className = 'aw-panel aw-p-help';
    helpPanel.setAttribute('data-rm-test-sibling', 'help');
    helpPanel.style.cssText = 'position:fixed;top:58px;right:12px;width:96px;height:38px;';
    const optionsPanel = document.createElement('section');
    optionsPanel.className = 'aw-panel aw-p-options';
    optionsPanel.setAttribute('data-rm-test-sibling', 'options');
    optionsPanel.style.cssText = 'position:fixed;top:104px;right:12px;width:118px;height:38px;';
    const toolDockPanel = document.createElement('section');
    toolDockPanel.className = 'aw-panel aw-p-tool-dock';
    toolDockPanel.setAttribute('data-rm-test-sibling', 'tool-dock');
    toolDockPanel.style.cssText = 'position:fixed;top:150px;right:12px;width:220px;height:40px;';
    const compassPanel = document.createElement('section');
    compassPanel.className = 'aw-panel aw-p-compass';
    compassPanel.setAttribute('data-rm-test-sibling', 'compass');
    compassPanel.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);width:320px;height:36px;';
    const captionsPanel = document.createElement('section');
    captionsPanel.className = 'aw-p-audio-captions';
    captionsPanel.setAttribute('data-rm-test-sibling', 'captions');
    captionsPanel.style.cssText =
      'position:fixed;bottom:18px;left:50%;transform:translateX(-50%);width:320px;height:64px;';
    const capPill = document.createElement('div');
    capPill.className = 'aw-cap-pill';
    capPill.textContent = '[Wind] Canyon breeze';
    captionsPanel.append(capPill);
    const toastEl = document.createElement('div');
    toastEl.className = 'aw-toast aw-show';
    toastEl.setAttribute('data-rm-test-sibling', 'toast');
    toastEl.style.cssText =
      'position:fixed;bottom:152px;left:50%;transform:translateX(-50%);width:220px;height:34px;';
    document.body.append(
      sharePanel,
      helpPanel,
      optionsPanel,
      toolDockPanel,
      compassPanel,
      captionsPanel,
      toastEl,
    );

    if (root && card) {
      // Desktop 1440×900: sits left of all 4 live `.aw-top-right` panels & clear of Compass, captions & toast.
      const rootRect1440 = root.getBoundingClientRect();
      const cardRect1440 = card.getBoundingClientRect();
      for (const panel of [sharePanel, helpPanel, optionsPanel, toolDockPanel, compassPanel]) {
        expect(rectsOverlap(rootRect1440, panel.getBoundingClientRect())).toBe(false);
        expect(rectsOverlap(cardRect1440, panel.getBoundingClientRect())).toBe(false);
      }
      expect(rectsOverlap(cardRect1440, captionsPanel.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(cardRect1440, toastEl.getBoundingClientRect())).toBe(false);

      // Tablet 820×820: switches to right: 12px & clears all 4 live `.aw-top-right` panels (`top: 204px`), stepping 204 -> 156 -> 108 -> 60px.
      await page.viewport(820, 820);
      expect(getComputedStyle(root).right).toBe('12px');
      expect(getComputedStyle(root).top).toBe('204px');
      const cardRect820 = card.getBoundingClientRect();
      for (const panel of [sharePanel, helpPanel, optionsPanel, toolDockPanel, compassPanel]) {
        expect(rectsOverlap(cardRect820, panel.getBoundingClientRect())).toBe(false);
      }
      expect(rectsOverlap(cardRect820, toastEl.getBoundingClientRect())).toBe(false);
      toolDockPanel.hidden = true;
      expect(getComputedStyle(root).top).toBe('156px');
      optionsPanel.hidden = true;
      expect(getComputedStyle(root).top).toBe('108px');
      helpPanel.hidden = true;
      expect(getComputedStyle(root).top).toBe('60px');
      helpPanel.hidden = false;
      optionsPanel.hidden = false;
      toolDockPanel.hidden = false;

      // Mobile 390×844: full-width on-screen card (`width > 340px`, 0 px horizontal/vertical overflow,
      // never pushed -196px off-screen!) clear of ALL 4 live `.aw-top-right` panels + captions + toast.
      await page.viewport(390, 844);
      expect(getComputedStyle(root).top).toBe('204px');
      const rootRect390 = root.getBoundingClientRect();
      const cardRect390 = card.getBoundingClientRect();
      expect(rootRect390.left).toBeGreaterThanOrEqual(0);
      expect(rootRect390.right).toBeLessThanOrEqual(390.5);
      expect(cardRect390.left).toBeGreaterThanOrEqual(0);
      expect(cardRect390.right).toBeLessThanOrEqual(390.5);
      expect(cardRect390.width).toBeGreaterThan(340);
      expect(cardRect390.bottom).toBeLessThanOrEqual(844.5);
      for (const panel of [sharePanel, helpPanel, optionsPanel, toolDockPanel]) {
        expect(rectsOverlap(rootRect390, panel.getBoundingClientRect())).toBe(false);
        expect(rectsOverlap(cardRect390, panel.getBoundingClientRect())).toBe(false);
      }
      expect(rectsOverlap(cardRect390, captionsPanel.getBoundingClientRect())).toBe(false);
      expect(rectsOverlap(cardRect390, toastEl.getBoundingClientRect())).toBe(false);

      toolDockPanel.hidden = true;
      optionsPanel.hidden = true;
      helpPanel.hidden = true;
      expect(getComputedStyle(root).top).toBe('60px');

      await page.viewport(1440, 900);
    }
    for (const el of [
      sharePanel,
      helpPanel,
      optionsPanel,
      toolDockPanel,
      compassPanel,
      captionsPanel,
      toastEl,
    ]) {
      el.remove();
    }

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
        '.aw-rm-habitat-class',
        '.aw-rm-strip-status',
        '.aw-rm-pins-summary',
      ]) {
        const el = card.querySelector<HTMLElement>(sel);
        if (el) {
          expect(
            contrastRatio(getComputedStyle(el).color, cardCs.backgroundColor),
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (const btnSel of [
        'button[data-minimap-zoom="full"]',
        'button[data-minimap-zoom="local"]',
        'button[data-action="copy-position-link"]',
      ]) {
        const el = card.querySelector<HTMLElement>(btnSel);
        if (el) {
          const cs = getComputedStyle(el);
          expect(contrastRatio(cs.color, cs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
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

    // Clean View (`body:has(.aw-ui.aw-clean)` and `body.aw-clean`) hides widget cleanly.
    const hud = document.createElement('div');
    hud.className = 'aw-ui aw-clean';
    document.body.appendChild(hud);
    if (root) expect(getComputedStyle(root).display).toBe('none');
    hud.remove();

    document.body.classList.add('aw-clean');
    if (root) expect(getComputedStyle(root).display).toBe('none');
    document.body.classList.remove('aw-clean');

    // Ring change clears tactical pins cleanly.
    for (const cb of ringCbs) cb({ spec: { ...baseSpec, ends: 'rim' } });
    expect(activeCtrl.tacticalPins()).toHaveLength(0);
    expect(pinsSummary?.hidden).toBe(true);

    // Full idempotent stop().
    activeCtrl.stop();
    activeCtrl.stop();
    expect(document.querySelector('.aw-rm-root')).toBeNull();
    expect(document.getElementById('aw-ring-minimap-style')).toBeNull();
  });
});
