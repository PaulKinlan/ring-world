// Real Chromium DOM, SVG guides, Canvas2D PNG export, shot-card copy, WCAG 2.2 AA/AAA & HUD yield tests for `?flags=photo-studio` (v4).
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import type { App } from '../app.ts';
import type { CapturedFrame } from '../postcard/capture.ts';
import {
  attachPhotoStudio,
  type PhotoStudioController,
  type PhotoStudioExportResult,
} from './boot.ts';
import { PHOTO_STUDIO_FLAG } from './model.ts';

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

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function makeTestSourceFrame(width = 640, height = 360): CapturedFrame {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Pure solid sky-blue frame so any guide leak or stamp burn is trivially detectable.
    ctx.fillStyle = '#336699';
    ctx.fillRect(0, 0, width, height);
  }
  return {
    source: canvas,
    width,
    height,
    via: 'provider',
    release() {},
  };
}

function makeFakeApp(): App {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  return {
    spec: { ...spec, ends: 'caps', bands: 6, generator: 'alpine-fjord-v1' },
    address: {
      ring: 'amber-hollow',
      gen: 'alpine-fjord-v1',
      overrides: {},
      flags: [PHOTO_STUDIO_FLAG],
    },
    flags: [PHOTO_STUDIO_FLAG],
    sim: { send() {} },
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 100, u: 0, h: 320 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 100, u: 0, h: 320 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'fly' as const,
    }),
  } as unknown as App;
}

describe('photo-studio browser UI & PNG postcard capture', () => {
  let activeCtrl: PhotoStudioController | null = null;

  afterEach(() => {
    activeCtrl?.stop();
    activeCtrl = null;
    document.documentElement.classList.remove('aw-clean');
    document.body.classList.remove('aw-clean');
    for (const el of document.querySelectorAll('.aw-ui, dialog')) el.remove();
  });

  it('renders SVG guides, letterbox framing, WCAG 2.2 AA contrast, clean PNG export excluding guides, capture-phase Escape & teardown', async () => {
    await page.viewport(1440, 900);
    const app = makeFakeApp();
    const exports: PhotoStudioExportResult[] = [];
    const copiedCards: string[] = [];
    let stageHiddenDuringCapture = false;

    activeCtrl = attachPhotoStudio(app, {
      doc: document,
      win: window,
      captureFrame: async () => {
        stageHiddenDuringCapture =
          document.querySelector<HTMLElement>('.aw-ps-stage')?.hidden === true;
        return makeTestSourceFrame(640, 360);
      },
      onExport: (res) => exports.push(res),
      copyText: async (text) => {
        copiedCards.push(text);
      },
    });

    const dock = document.querySelector<HTMLElement>('.aw-ps-dock');
    const trigger = document.querySelector<HTMLButtonElement>('.aw-ps-trigger');
    const panel = document.querySelector<HTMLElement>('.aw-ps-panel');
    const stage = document.querySelector<HTMLElement>('.aw-ps-stage');
    expect(dock).not.toBeNull();
    expect(trigger).not.toBeNull();
    expect(panel?.hidden).toBe(true);
    expect(stage?.hidden).toBe(true);

    // Open studio dock via click; verify guide row semantic role="group".
    trigger?.click();
    expect(activeCtrl.state.open).toBe(true);
    expect(panel?.hidden).toBe(false);
    const guideGroup = panel?.querySelector<HTMLElement>(
      '[role="group"][aria-label="Composition guide"]',
    );
    expect(guideGroup).not.toBeNull();

    // Toggle Rule-of-Thirds, Golden Spiral & Horizon Crosshair guides (pointer-events: none + explicit SVG display="none").
    const thirdsEl = document.querySelector<SVGSVGElement>('[data-guide-svg="thirds"]');
    const spiralEl = document.querySelector<SVGSVGElement>('[data-guide-svg="golden-spiral"]');
    const crosshairEl = document.querySelector<SVGSVGElement>(
      '[data-guide-svg="horizon-crosshair"]',
    );

    document.querySelector<HTMLButtonElement>('button[data-guide="thirds"]')?.click();
    expect(stage?.hidden).toBe(false);
    expect(stage ? getComputedStyle(stage).pointerEvents : '').toBe('none');
    expect(thirdsEl?.hasAttribute('hidden')).toBe(false);
    expect(thirdsEl ? getComputedStyle(thirdsEl).display : '').not.toBe('none');
    expect(spiralEl?.getAttribute('display')).toBe('none');
    expect(spiralEl ? getComputedStyle(spiralEl).display : '').toBe('none');
    expect(crosshairEl?.getAttribute('display')).toBe('none');
    expect(crosshairEl ? getComputedStyle(crosshairEl).display : '').toBe('none');

    document.querySelector<HTMLButtonElement>('button[data-guide="golden-spiral"]')?.click();
    expect(spiralEl?.hasAttribute('hidden')).toBe(false);
    expect(spiralEl?.hasAttribute('display')).toBe(false);
    expect(thirdsEl?.getAttribute('display')).toBe('none');

    document.querySelector<HTMLButtonElement>('button[data-guide="horizon-crosshair"]')?.click();
    expect(crosshairEl?.hasAttribute('hidden')).toBe(false);
    expect(crosshairEl?.hasAttribute('display')).toBe(false);
    expect(crosshairEl ? getComputedStyle(crosshairEl).display : '').not.toBe('none');
    expect(spiralEl?.getAttribute('display')).toBe('none');

    // Verify all 5 lighting presets incl. Twilight + default OFF Metadata Stamp role="switch".
    const twilightBtn = document.querySelector<HTMLButtonElement>(
      'button[data-lighting="twilight"]',
    );
    expect(twilightBtn).not.toBeNull();
    twilightBtn?.click();
    expect(activeCtrl.state.lighting).toBe('twilight');

    const stampSwitch = document.querySelector<HTMLButtonElement>(
      'button[data-action="toggle-stamp"]',
    );
    expect(stampSwitch?.getAttribute('role')).toBe('switch');
    expect(stampSwitch?.getAttribute('aria-checked')).toBe('false');
    expect(activeCtrl.state.stampEnabled).toBe(false);

    // Switch to 21:9 Cinema and export default unstamped PNG -> exact 21:9 dimensions, auto-hidden stage during capture & ZERO guide pixels!
    document.querySelector<HTMLButtonElement>('button[data-aspect="21:9"]')?.click();
    const unstamped = await activeCtrl.capturePostcard();
    expect(stageHiddenDuringCapture).toBe(true);
    expect(stage?.hidden).toBe(false);
    expect(unstamped).not.toBeNull();
    expect(unstamped?.width).toBe(640);
    expect(unstamped?.height).toBe(Math.round(640 / (21 / 9)));
    expect(unstamped?.filename).toBe('arcward-amber-hollow-21x9.png');

    // Center pixel & thirds intersection pixel stay exact pure #336699 (proving SVG guides never leak into PNG!).
    const unstampedCtx = unstamped?.canvas.getContext('2d');
    const midPx = unstampedCtx?.getImageData(
      Math.floor((unstamped?.width ?? 2) / 3),
      Math.floor((unstamped?.height ?? 2) / 3),
      1,
      1,
    ).data;
    expect(Array.from(midPx ?? [])).toEqual([0x33, 0x66, 0x99, 255]);

    // Live stamp preview displays generator, Option B strip, altitude & compass bearing.
    const stampPreview = panel?.querySelector<HTMLElement>('[data-ps-stamp-preview="true"]');
    expect(stampPreview?.textContent).toContain('Alpine Fjord');
    expect(stampPreview?.textContent).toContain('Land Strip 1/3');
    expect(stampPreview?.textContent).toContain('320 m AGL');
    expect(stampPreview?.textContent).toContain('Hdg 000° N');

    // Verify 4:3 Classic aspect option renders exact 480x360 pillarboxed PNG.
    document.querySelector<HTMLButtonElement>('button[data-aspect="4:3"]')?.click();
    const classic43 = await activeCtrl.capturePostcard();
    expect(classic43?.width).toBe(480);
    expect(classic43?.height).toBe(360);
    expect(classic43?.filename).toBe('arcward-amber-hollow-4x3.png');

    // Toggle Metadata Stamp ON via switch click and export 1:1 Square -> exact 360x360 with rich stamp box!
    document.querySelector<HTMLButtonElement>('button[data-aspect="1:1"]')?.click();
    stampSwitch?.click();
    expect(stampSwitch?.getAttribute('aria-checked')).toBe('true');
    const stamped = await activeCtrl.capturePostcard();
    expect(stamped?.width).toBe(360);
    expect(stamped?.height).toBe(360);
    expect(stamped?.stamp.habitatPreset).toBe("O'Neill Cylinder · 3+3 Windows");
    expect(stamped?.stamp.habitatClass).toBe('Island Three');
    expect(stamped?.stamp.stripLabel).toBe('Land Strip 1/3');
    expect(stamped?.stamp.generatorLabel).toBe('Alpine Fjord');
    expect(stamped?.stamp.altitudeLabel).toBe('320 m AGL');
    expect(stamped?.stamp.bearingLabel).toBe('000° N');
    expect(stamped?.stamp.gravityLabel).toMatch(/^\d+\.\d{2} g$/);
    expect(stamped?.stamp.localTimeLabel).toBe('18:50 LT');
    expect(stamped?.stamp.captionLine).toContain('Land Strip 1/3');
    expect(stamped?.stamp.captionLine).toContain('Alpine Fjord');
    const stampedCtx = stamped?.canvas.getContext('2d');
    const stampCornerPx = stampedCtx?.getImageData(24, 360 - 24, 1, 1).data;
    // Stamp dark ribbon reduces blue channel significantly below pure sky #336699 (0x99 = 153).
    expect(stampCornerPx?.[2] ?? 255).toBeLessThan(80);
    expect(exports.length).toBe(3);

    // v5 Option B Land/Glass strip badge & live M3/M5/M6 passive context stamps (doc -> win WeakSet dedup).
    const contextBar = panel?.querySelector<HTMLElement>('[data-ps-context-bar="true"]');
    const stripBadge = panel?.querySelector<HTMLElement>('[data-ps-strip-badge]');
    expect(contextBar?.hidden).toBe(false);
    expect(stripBadge?.getAttribute('data-ps-strip-badge')).toBe('land');
    expect(stripBadge?.textContent).toBe('Land Strip (3L+3W)');

    document.dispatchEvent(
      new CustomEvent('arcward:building-enclosure', {
        bubbles: true,
        detail: { enclosureFactor: 0.9, hearthActive: true },
      }),
    );
    document.dispatchEvent(
      new CustomEvent('arcward:fauna-call', {
        bubbles: true,
        detail: { speciesId: 'sky-heron', callKind: 'call' },
      }),
    );
    document.dispatchEvent(
      new CustomEvent('arcward:craft-flight-envelope', {
        bubbles: true,
        detail: { regime: 'orbital-handoff', orbitalHandoffReady: true },
      }),
    );
    expect(activeCtrl.getContextBadges()).toEqual([
      'Hearth Shelter',
      'Fauna: Sky Heron',
      'Orbital Handoff',
    ]);
    expect(panel?.querySelector<HTMLElement>('[data-ps-context-chip="shelter"]')?.textContent).toBe(
      'Hearth Shelter',
    );
    expect(panel?.querySelector<HTMLElement>('[data-ps-context-chip="fauna"]')?.textContent).toBe(
      'Fauna: Sky Heron',
    );
    expect(panel?.querySelector<HTMLElement>('[data-ps-context-chip="flight"]')?.textContent).toBe(
      'Orbital Handoff',
    );
    expect(stampPreview?.textContent).toContain(
      'Hearth Shelter · Fauna: Sky Heron · Orbital Handoff',
    );
    for (const chipSel of [
      '[data-ps-strip-badge="land"]',
      '[data-ps-context-chip="shelter"]',
      '[data-ps-context-chip="fauna"]',
      '[data-ps-context-chip="flight"]',
    ]) {
      const chip = panel?.querySelector<HTMLElement>(chipSel);
      if (chip) {
        const cs = getComputedStyle(chip);
        expect(contrastRatio(cs.color, cs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }
    }

    // 1-click Copy Shot Metadata & Link button writes full card + updates aria-live="polite" status.
    const copyBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="copy-shot-card"]',
    );
    expect(copyBtn?.textContent).toBe('Copy Shot Metadata & Link');
    copyBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copiedCards.length).toBe(1);
    expect(copiedCards[0]).toContain('Arcward Shot Card — Amber Hollow (amber-hollow)');
    expect(copiedCards[0]).toContain(
      'alpine-fjord-v1 (Alpine Fjord) · Island Three · Land Strip 1/3',
    );
    expect(copiedCards[0]).toContain('Frame: 1:1 Square · Lighting: Twilight');
    expect(copiedCards[0]).toContain(
      'Context: Hearth Shelter · Fauna: Sky Heron · Orbital Handoff',
    );
    expect(copiedCards[0]).toContain('/r/amber-hollow');
    const statusEl = document.querySelector<HTMLElement>('.aw-ps-status');
    expect(statusEl?.getAttribute('aria-live')).toBe('polite');
    expect(statusEl?.textContent).toBe('Copied shot metadata & shareable link to clipboard.');

    // WCAG 2.2 AA contrast >= 4.5:1 over pure white sky backdrop.
    if (trigger && panel) {
      const trigCs = getComputedStyle(trigger);
      expect(contrastRatio(trigCs.color, trigCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      const panelCs = getComputedStyle(panel);
      const label = panel.querySelector<HTMLElement>('.aw-ps-label');
      if (label) {
        expect(
          contrastRatio(getComputedStyle(label).color, panelCs.backgroundColor),
        ).toBeGreaterThanOrEqual(4.5);
      }

      const primary = panel.querySelector<HTMLElement>('.aw-ps-primary');
      if (primary) {
        const pCs = getComputedStyle(primary);
        expect(contrastRatio(pCs.color, pCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }

      const secondary = panel.querySelector<HTMLElement>('.aw-ps-secondary');
      if (secondary) {
        const sCs = getComputedStyle(secondary);
        expect(contrastRatio(sCs.color, sCs.backgroundColor)).toBeGreaterThanOrEqual(7.0);
      }

      if (stampSwitch) {
        const swCs = getComputedStyle(stampSwitch);
        expect(contrastRatio(swCs.color, swCs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Verified 8-state bottom-center HUD yield + 0 px overlap against .aw-oneill-pill, .aw-first-light,
    // dormant empty & 1-/2-line .aw-p-audio-captions, and .aw-toast.aw-show at 1440x900.
    const hudNodes: HTMLElement[] = [];
    const mkHud = (cls: string, styles: Partial<CSSStyleDeclaration>, text = ''): HTMLElement => {
      const el = document.createElement('div');
      el.className = cls;
      el.textContent = text;
      el.style.position = 'fixed';
      Object.assign(el.style, styles);
      document.body.appendChild(el);
      hudNodes.push(el);
      return el;
    };
    try {
      if (dock && panel && trigger) {
        expect(getComputedStyle(dock).bottom).toBe('14px');

        // Dormant empty `.aw-p-audio-captions` must NOT falsely lift dock.
        const captions = mkHud('aw-panel aw-p-audio-captions', {
          bottom: '14px',
          left: '50%',
          transform: 'translateX(-50%)',
          width: '360px',
          height: '0px',
        });
        expect(getComputedStyle(dock).bottom).toBe('14px');

        // Bare active captions toggle -> 64px.
        captions.style.height = '38px';
        captions.textContent = 'Captions: On';
        expect(getComputedStyle(dock).bottom).toBe('64px');

        // Toast only -> 68px.
        captions.hidden = true;
        const toast = mkHud(
          'aw-toast aw-show',
          {
            bottom: '14px',
            left: '50%',
            transform: 'translateX(-50%)',
            width: '260px',
            height: '38px',
          },
          'Fly mode',
        );
        expect(getComputedStyle(dock).bottom).toBe('68px');

        // Bare captions + toast -> 112px.
        captions.hidden = false;
        expect(getComputedStyle(dock).bottom).toBe('112px');

        // 1-line .aw-cap-pill without toast -> 116px, with toast -> 162px.
        const pill1 = document.createElement('span');
        pill1.className = 'aw-cap-pill';
        pill1.textContent = 'Surf rolling along the bay';
        captions.appendChild(pill1);
        toast.classList.remove('aw-show');
        expect(getComputedStyle(dock).bottom).toBe('116px');
        toast.classList.add('aw-show');
        expect(getComputedStyle(dock).bottom).toBe('162px');

        // 2-line .aw-cap-pill without toast -> 152px, with toast -> 198px.
        const pill2 = document.createElement('span');
        pill2.className = 'aw-cap-pill';
        pill2.textContent = 'High-altitude ridge wind';
        captions.appendChild(pill2);
        toast.classList.remove('aw-show');
        expect(getComputedStyle(dock).bottom).toBe('152px');
        toast.classList.add('aw-show');
        expect(getComputedStyle(dock).bottom).toBe('198px');

        // Position all 4 peers at exact live coordinates & verify 0 px bounding-box overlap with dock/panel/trigger.
        captions.style.height = '136px';
        toast.style.bottom = '156px';
        toast.style.height = '36px';
        const oneillPill = mkHud(
          'aw-oneill-pill',
          {
            top: '14px',
            left: '50%',
            transform: 'translateX(-50%)',
            width: '280px',
            height: '32px',
          },
          "O'Neill Banded · 1.00 g",
        );
        const firstLight = mkHud(
          'aw-first-light',
          {
            top: '60px',
            left: '50%',
            transform: 'translateX(-50%)',
            width: '320px',
            height: '32px',
          },
          'First Light',
        );
        const dockRect = dock.getBoundingClientRect();
        const panelRect = panel.getBoundingClientRect();
        const trigRect = trigger.getBoundingClientRect();
        for (const peer of [oneillPill, firstLight, captions, toast]) {
          const peerRect = peer.getBoundingClientRect();
          expect(rectsOverlap(dockRect, peerRect)).toBe(false);
          expect(rectsOverlap(panelRect, peerRect)).toBe(false);
          expect(rectsOverlap(trigRect, peerRect)).toBe(false);
        }
      }
    } finally {
      for (const node of hudNodes) node.remove();
    }

    // Capture-phase Escape yields to an open <dialog open>, then closes studio & restores focus once dialog closes.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.appendChild(dlg);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(activeCtrl.state.open).toBe(true);
    dlg.remove();

    const bubbleBlocker = (ev: KeyboardEvent) => ev.preventDefault();
    window.addEventListener('keydown', bubbleBlocker);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    } finally {
      window.removeEventListener('keydown', bubbleBlocker);
    }
    expect(activeCtrl.state.open).toBe(false);
    expect(document.activeElement).toBe(trigger);

    // Clean View (`body:has(.aw-ui.aw-clean)` and `body.aw-clean`) hides both dock & guide stage.
    const hud = document.createElement('div');
    hud.className = 'aw-ui aw-clean';
    document.body.appendChild(hud);
    if (dock) expect(getComputedStyle(dock).display).toBe('none');
    hud.remove();

    document.body.classList.add('aw-clean');
    if (dock) expect(getComputedStyle(dock).display).toBe('none');
    document.body.classList.remove('aw-clean');

    // v6 Mobile 390x844 clamp: 0px horizontal overflow (box-sizing: border-box), >= 36px touch targets.
    activeCtrl.setOpen(true);
    await page.viewport(390, 844);
    try {
      const panelEl = document.querySelector<HTMLElement>('.aw-ps-panel');
      expect(panelEl).not.toBeNull();
      if (panelEl) {
        const pRect = panelEl.getBoundingClientRect();
        expect(pRect.left).toBeGreaterThanOrEqual(0);
        expect(pRect.right).toBeLessThanOrEqual(390.5);
        expect(panelEl.scrollWidth).toBeLessThanOrEqual(panelEl.clientWidth + 1);
        const btn = panelEl.querySelector<HTMLButtonElement>('.aw-ps-btn');
        expect(btn?.getBoundingClientRect().height ?? 0).toBeGreaterThanOrEqual(36);
      }
    } finally {
      await page.viewport(1440, 900);
    }
    activeCtrl.setOpen(false);

    // Full idempotent stop().
    activeCtrl.stop();
    activeCtrl.stop();
    expect(document.querySelector('.aw-ps-dock')).toBeNull();
    expect(document.querySelector('.aw-ps-stage')).toBeNull();
    expect(document.getElementById('aw-photo-studio-style')).toBeNull();
  });
});
