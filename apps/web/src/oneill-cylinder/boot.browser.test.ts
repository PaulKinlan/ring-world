// Real Chromium DOM, WCAG 2.2 AA contrast, Option B strip readout, quick warps, preset links,
// capture-phase Escape & Clean View tests for `?flags=oneill-cylinder` HUD v2 (Refs #2219).
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { ONEILL_CYLINDER_FLAG } from '@arcward/render';
import { afterEach, describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { buildRing } from '../world.ts';
import { attachOneillCylinder, type OneillCylinderController } from './boot.ts';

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

function makeBrowserMockApp(baseSpec: RingSpec) {
  let activeSpec: RingSpec = baseSpec;
  let livePos: RingPos = { ts0: 0, s: 1_700, u: -2_000, h: 1_400 };
  const simSent: Array<{ type?: string; mode?: string; pos?: RingPos }> = [];
  const updates: AppRingUpdate[] = [];

  const app = {
    get spec() {
      return activeSpec;
    },
    address: {
      ring: 'velvet-ridge',
      overrides: {},
      flags: [ONEILL_CYLINDER_FLAG],
    },
    flags: [ONEILL_CYLINDER_FLAG],
    sim: {
      send(msg: { type?: string; mode?: string; pos?: RingPos }) {
        simSent.push(msg);
        if (msg.type === 'teleport' && msg.pos) {
          livePos = msg.pos;
        }
      },
    },
    readLiveView: () => ({ tick: 1, pos: livePos, look: [Math.PI / 2, 0.1] as const }),
    readCurrentView: () => ({
      pos: livePos,
      look: [Math.PI / 2, 0.1] as const,
      timeS: 1000,
      mode: 'fly' as const,
    }),
    updateRing(next: AppRingUpdate) {
      activeSpec = next.spec;
      livePos = next.spawn;
      updates.push(next);
    },
  } as unknown as App;

  return {
    app,
    simSent,
    updates,
    setLivePos(pos: RingPos) {
      livePos = pos;
    },
  };
}

describe('oneill-cylinder HUD v2 browser UI, WCAG 2.2 AA contrast & capture Escape (#2219)', () => {
  let activeCtrl: OneillCylinderController | null = null;

  afterEach(() => {
    activeCtrl?.stop();
    activeCtrl = null;
    document.documentElement.classList.remove('aw-clean');
    for (const el of document.querySelectorAll('.aw-ui, dialog')) el.remove();
  });

  it('preserves .aw-oneill-pill at top: 64px, expands inspector popover with strip/g(h) telemetry, warps, preset links, WCAG AA & Escape', () => {
    const baseSpec = buildRing('velvet-ridge', {}).spec;
    const { app, simSent, updates } = makeBrowserMockApp(baseSpec);

    activeCtrl = attachOneillCylinder(app, {
      document,
      win: window,
      search: '?flags=oneill-cylinder&cylinder=banded-cylinder',
      pathname: '/r/velvet-ridge',
    });

    // Existing `.aw-oneill-pill` preserved at top: 64px with zero extra HUD pills.
    const pill = document.querySelector<HTMLElement>('.aw-oneill-pill');
    const popover = document.querySelector<HTMLElement>('.aw-oneill-popover');
    const inspectBtn = document.querySelector<HTMLButtonElement>(
      'button[data-action="toggle-inspector"]',
    );
    expect(pill).not.toBeNull();
    expect(popover).not.toBeNull();
    expect(inspectBtn).not.toBeNull();
    expect(pill ? getComputedStyle(pill).top : '').toBe('64px');
    expect(popover?.hidden).toBe(true);
    expect(inspectBtn?.getAttribute('aria-expanded')).toBe('false');

    // Open inspector popover -> live Option B strip, R, W & effective g(h) displayed.
    inspectBtn?.click();
    expect(activeCtrl.inspectorOpen).toBe(true);
    expect(popover?.hidden).toBe(false);
    expect(inspectBtn?.getAttribute('aria-expanded')).toBe('true');

    const stripEl = document.querySelector<HTMLElement>('[data-oneill-strip]');
    const radiusEl = document.querySelector<HTMLElement>('[data-oneill-radius]');
    const lengthEl = document.querySelector<HTMLElement>('[data-oneill-length]');
    const gravityEl = document.querySelector<HTMLElement>('[data-oneill-gravity]');
    expect(stripEl?.textContent).toBe('Land Strip 1/3');
    expect(stripEl?.dataset.stripKind).toBe('land');
    expect(radiusEl?.textContent).toBe('3.20 km');
    expect(lengthEl?.textContent).toBe('32.0 km');
    expect(gravityEl?.textContent).toMatch(/^\d+\.\d{2} g$/);

    // 1-click Land Strip 2 & Land Strip 3 warps send fly-mode teleports and update readout.
    document.querySelector<HTMLButtonElement>('button[data-warp="land-2"]')?.click();
    expect(stripEl?.textContent).toBe('Land Strip 2/3');
    const tp2 = [...simSent].reverse().find((m) => m.type === 'teleport');
    expect(tp2?.pos && absS(tp2.pos) / (app.spec?.circumferenceM ?? 1)).toBeCloseTo(5 / 12, 4);

    document.querySelector<HTMLButtonElement>('button[data-warp="land-3"]')?.click();
    expect(stripEl?.textContent).toBe('Land Strip 3/3');

    // 1-click Zero-G Axis Vista (0.72 R) warps cleanly below 0.85 R ceiling.
    document.querySelector<HTMLButtonElement>('button[data-warp="axis-vista"]')?.click();
    const tpAxis = [...simSent].reverse().find((m) => m.type === 'teleport');
    expect(tpAxis?.pos?.h).toBe(Math.round(3_200 * 0.72));
    expect(
      document.querySelector<HTMLElement>('[data-oneill-status]')?.getAttribute('aria-live'),
    ).toBe('polite');

    // Shareable Habitat Preset Switcher links carry exact deep links and hot-swap live on click.
    const deepLink = document.querySelector<HTMLAnchorElement>(
      'a[data-preset-link="deep-cylinder"]',
    );
    expect(deepLink?.getAttribute('href')).toContain('cylinder=deep-cylinder');
    const updatesBefore = updates.length;
    deepLink?.click();
    expect(updates.length).toBe(updatesBefore + 1);
    expect(activeCtrl.selection).toBe('deep-cylinder');
    expect(document.querySelector<HTMLElement>('[data-oneill-habitat]')?.textContent).toBe(
      'Deep Cylinder · 49 km',
    );
    expect(deepLink?.getAttribute('aria-current')).toBe('page');

    // WCAG 2.2 AA contrast >= 4.5:1 over white sky backdrop across pill, buttons, popover, badges & links.
    const checkContrast = (el: HTMLElement | null) => {
      if (!el) return;
      const cs = getComputedStyle(el);
      expect(contrastRatio(cs.color, cs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    };
    checkContrast(pill);
    checkContrast(inspectBtn);
    checkContrast(popover);
    checkContrast(stripEl);
    checkContrast(document.querySelector<HTMLElement>('button[data-warp="land-1"]'));
    checkContrast(document.querySelector<HTMLElement>('button[data-warp="axis-vista"]'));
    checkContrast(deepLink);

    // Capture-phase Escape respects open <dialog open>, then closes popover & restores focus.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.appendChild(dlg);
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    expect(activeCtrl.inspectorOpen).toBe(true);
    dlg.remove();

    const bubbleBlocker = (ev: KeyboardEvent) => ev.preventDefault();
    window.addEventListener('keydown', bubbleBlocker);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', cancelable: true }));
    } finally {
      window.removeEventListener('keydown', bubbleBlocker);
    }
    expect(activeCtrl.inspectorOpen).toBe(false);
    expect(popover?.hidden).toBe(true);
    expect(document.activeElement).toBe(inspectBtn);

    // CSSOM verifies @media (forced-colors: active) restores ButtonFace/ButtonText, Highlight focus, and matching :hover specificity (#3061).
    const styleEl = document.getElementById('aw-oneill-cylinder-style') as HTMLStyleElement | null;
    expect(styleEl?.sheet).not.toBeNull();
    const fcRule = Array.from(styleEl?.sheet?.cssRules ?? []).find(
      (r) =>
        typeof CSSMediaRule !== 'undefined' &&
        r instanceof CSSMediaRule &&
        r.conditionText.includes('forced-colors: active'),
    ) as CSSMediaRule | undefined;
    expect(fcRule).toBeDefined();
    const fcCss = Array.from(fcRule?.cssRules ?? [])
      .map((r) => r.cssText)
      .join('\n')
      .toLowerCase();
    expect(fcCss).toContain('.aw-oneill-btn:hover:not(:disabled)');
    expect(fcCss).toContain('.aw-oneill-action:hover:not(:disabled)');
    expect(fcCss).toContain('.aw-oneill-action--accent:hover:not(:disabled)');
    expect(fcCss).toContain('.aw-oneill-close:hover');
    expect(fcCss).toContain('.aw-oneill-link:hover');
    expect(fcCss).toContain('buttonface');
    expect(fcCss).toContain('buttontext');
    expect(fcCss).toContain('highlight');
    // Chromium versions serialise the shorthand in different orders
    // ("2px solid highlight" or "highlight solid 2px"), so compare the parts.
    const fcOutline = /outline:\s*([^;]+);/.exec(fcCss)?.[1]?.trim().split(/\s+/).sort();
    expect(fcOutline).toEqual(['2px', 'highlight', 'solid']);

    // Clean View hides both `.aw-oneill-pill` and `.aw-oneill-popover`.
    activeCtrl.setInspectorOpen(true);
    const hud = document.createElement('div');
    hud.className = 'aw-ui aw-clean';
    document.body.appendChild(hud);
    if (pill) expect(getComputedStyle(pill).display).toBe('none');
    if (popover) expect(getComputedStyle(popover).display).toBe('none');
    hud.remove();

    // Idempotent stop() removes pill, popover & ref-counted <style>.
    activeCtrl.stop();
    activeCtrl.stop();
    expect(document.querySelector('.aw-oneill-pill')).toBeNull();
    expect(document.querySelector('.aw-oneill-popover')).toBeNull();
    expect(document.getElementById('aw-oneill-cylinder-style')).toBeNull();
  });
});
