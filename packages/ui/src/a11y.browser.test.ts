// Automated WCAG 2.2 AA accessibility audit for the mounted @arcward/ui overlay
// (docs/design/30-accessibility.md): semantics, ARIA validity, keyboard reachability,
// touch target sizes (24x24), contrast over worst-case white & black skies, and scaling.
import { frameMetric, gpuPassMetric, type ObsRecord, tickMetric } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { UI_CSS } from './style.ts';
import { mountFake } from './test-mount.ts';
import { fakeState } from './testing.ts';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
  };
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(css: string): Rgba | null {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/.exec(css);
  if (!m) return null;
  return {
    r: Number(m[1]),
    g: Number(m[2]),
    b: Number(m[3]),
    a: m[4] === undefined ? 1 : Number(m[4]),
  };
}

function composite(fg: Rgba, bg: Rgba): Rgba {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
    a,
  };
}

function relLuminance(c: Rgba): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function effectiveBackground(el: HTMLElement, backdrop: Rgba): Rgba {
  const chain: Rgba[] = [];
  let cur: HTMLElement | null = el;
  while (cur && !cur.classList.contains('aw-ui')) {
    const bg = parseColor(getComputedStyle(cur).backgroundColor);
    if (bg && bg.a > 0) chain.push(bg);
    cur = cur.parentElement;
  }
  let acc = backdrop;
  for (let i = chain.length - 1; i >= 0; i--) {
    const layer = chain[i];
    if (layer) acc = composite(layer, acc);
  }
  return acc;
}

function isVisible(el: HTMLElement): boolean {
  if (el.closest('[hidden]')) return false;
  if (el.classList.contains('aw-sr-only')) return false;
  const st = getComputedStyle(el);
  if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function accessibleName(root: HTMLElement, el: HTMLElement): string {
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel?.trim()) return ariaLabel.trim();
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => root.querySelector(`#${CSS.escape(id)}`)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
    if (text) return text;
  }
  if (el.id) {
    const label = root.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent?.trim();
    if (label) return label;
  }
  return el.textContent?.trim() ?? '';
}

function auditOverlay(root: HTMLElement, label: string): void {
  // 1. No positive tabindex anywhere; no interactive element inside aria-hidden="true".
  for (const el of root.querySelectorAll<HTMLElement>('[tabindex]')) {
    expect(el.tabIndex, `${label}: positive tabindex on ${el.outerHTML}`).toBeLessThanOrEqual(0);
  }
  for (const el of root.querySelectorAll<HTMLElement>('button, select, input, a[href]')) {
    expect(
      el.closest('[aria-hidden="true"]'),
      `${label}: focusable inside aria-hidden ${el.outerHTML}`,
    ).toBeNull();
  }

  // 2. Headings must not sit inside <summary> and must have non-empty text.
  for (const h of root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')) {
    expect(h.closest('summary'), `${label}: heading inside <summary>`).toBeNull();
    if (isVisible(h)) expect(h.textContent?.trim(), `${label}: empty heading`).toBeTruthy();
  }

  // 3. Every visible interactive control has an accessible name and >= 24x24 target (WCAG 2.5.8).
  const controls = [...root.querySelectorAll<HTMLElement>('button, select, input')].filter(
    isVisible,
  );
  for (const c of controls) {
    expect(accessibleName(root, c), `${label}: unnamed control ${c.outerHTML}`).toBeTruthy();
    const rect = c.getBoundingClientRect();
    expect(rect.width, `${label}: narrow target ${c.outerHTML}`).toBeGreaterThanOrEqual(24);
    expect(rect.height, `${label}: short target ${c.outerHTML}`).toBeGreaterThanOrEqual(24);
  }

  // 4. ARIA reference integrity & meter bounds & boolean attributes.
  for (const el of root.querySelectorAll<HTMLElement>('[aria-controls]')) {
    const id = el.getAttribute('aria-controls') ?? '';
    expect(
      root.querySelector(`#${CSS.escape(id)}`),
      `${label}: dangling aria-controls=${id}`,
    ).not.toBeNull();
  }
  for (const el of root.querySelectorAll<HTMLElement>('[aria-labelledby]')) {
    for (const id of (el.getAttribute('aria-labelledby') ?? '').split(/\s+/)) {
      if (!id) continue;
      expect(
        root.querySelector(`#${CSS.escape(id)}`)?.textContent?.trim(),
        `${label}: dangling aria-labelledby=${id}`,
      ).toBeTruthy();
    }
  }
  for (const el of root.querySelectorAll<HTMLElement>('[aria-expanded]')) {
    expect(['true', 'false']).toContain(el.getAttribute('aria-expanded'));
  }
  for (const el of root.querySelectorAll<HTMLElement>('[aria-pressed]')) {
    expect(['true', 'false']).toContain(el.getAttribute('aria-pressed'));
    expect(el.getAttribute('role'), `${label}: radio with aria-pressed ${el.outerHTML}`).not.toBe(
      'radio',
    );
    expect(
      el.dataset.awKind,
      `${label}: choice control with aria-pressed ${el.outerHTML}`,
    ).not.toBe('choice');
  }
  for (const el of root.querySelectorAll<HTMLElement>('[aria-checked]')) {
    expect(['true', 'false']).toContain(el.getAttribute('aria-checked'));
  }
  for (const group of root.querySelectorAll<HTMLElement>('[role="radiogroup"]')) {
    expect(accessibleName(root, group), `${label}: unnamed radiogroup`).toBeTruthy();
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(radios.length, `${label}: empty radiogroup`).toBeGreaterThan(0);
    for (const r of radios) {
      expect(['true', 'false'], `${label}: radio missing aria-checked`).toContain(
        r.getAttribute('aria-checked'),
      );
      expect(r.hasAttribute('aria-pressed'), `${label}: radio has aria-pressed`).toBe(false);
    }
    const visibleUsable = radios.filter(
      (r) => isVisible(r) && !(r as unknown as { disabled?: boolean }).disabled,
    );
    if (visibleUsable.length > 0) {
      const zeroTabs = visibleUsable.filter((r) => r.tabIndex === 0);
      expect(zeroTabs.length, `${label}: roving tabindex count`).toBe(1);
    }
  }
  for (const m of root.querySelectorAll<HTMLElement>('[role="meter"]')) {
    const min = Number(m.getAttribute('aria-valuemin'));
    const now = Number(m.getAttribute('aria-valuenow'));
    const max = Number(m.getAttribute('aria-valuemax'));
    expect(Number.isFinite(min) && Number.isFinite(now) && Number.isFinite(max)).toBe(true);
    expect(now, `${label}: meter below min`).toBeGreaterThanOrEqual(min);
    expect(now, `${label}: meter above max`).toBeLessThanOrEqual(max);
    expect(m.getAttribute('aria-label')?.trim()).toBeTruthy();
    expect(m.getAttribute('aria-valuetext')?.trim()).toBeTruthy();
  }

  // 5. Never put aria-label on unroled generic <div> or <span>.
  for (const el of root.querySelectorAll<HTMLElement>('div[aria-label], span[aria-label]')) {
    expect(el.getAttribute('role'), `${label}: aria-label on unroled ${el.outerHTML}`).toBeTruthy();
  }

  // 6. WCAG 2.2 AA contrast (>= 4.5:1) for visible text over BOTH bright white & dark black skies.
  const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
  const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
  const textEls = [
    ...root.querySelectorAll<HTMLElement>(
      'h2, label, dt, dd, output, button, select, p, li, .aw-title, .aw-sub, .aw-name, .aw-bar-val, .aw-hud-summary, .aw-hud-inspect, .aw-hud-res, .aw-mode-readout, .aw-fly-label, .aw-badge, .aw-survey-note, .aw-empty',
    ),
  ].filter(isVisible);
  for (const el of textEls) {
    if (!el.textContent?.trim()) continue;
    const fg = parseColor(getComputedStyle(el).color);
    if (!fg) continue;
    const overWhite = contrastRatio(fg, effectiveBackground(el, WHITE));
    const overBlack = contrastRatio(fg, effectiveBackground(el, BLACK));
    expect(
      overWhite,
      `${label}: low contrast over bright sky (${overWhite.toFixed(2)}:1) on ${el.outerHTML}`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      overBlack,
      `${label}: low contrast over dark sky (${overBlack.toFixed(2)}:1) on ${el.outerHTML}`,
    ).toBeGreaterThanOrEqual(4.5);
  }
}

const hist = (th: ObsRecord['th'], n: string, p95: number): ObsRecord => ({
  k: 'hist',
  n,
  th,
  t: Date.now(),
  count: 60,
  p50: p95 * 0.5,
  p95,
  p99: p95,
  max: p95,
});

describe('WCAG 2.2 AA automated accessibility audit (30-accessibility)', () => {
  it('passes across dev, error, collapsed, and clean-view states', async () => {
    const storage = memoryStorage();
    const { root, ui } = mountFake({
      dev: true,
      telemetry: true,
      gpc: false,
      arrival: 'fresh',
      storage,
      isAiming: () => true,
    });
    ui.sink.write([
      hist('render', frameMetric('render'), 2.6),
      hist('sim', tickMetric('sim'), 2.5),
      hist('render', gpuPassMetric('sky'), 1.1),
      { k: 'error', th: 'render', t: Date.now(), msg: 'GPUValidationError: test' },
    ]);
    ui.flush();

    // Dev + errors + first-run notice + onboarding hint + HUD with OK/WARN/OVER badges.
    auditOverlay(root, 'dev+errors');
    const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
    const hostStyle = getComputedStyle(host);
    const hostFontPx = parseFloat(hostStyle.fontSize);
    const hostLineRatio = parseFloat(hostStyle.lineHeight) / hostFontPx;
    expect(hostFontPx, 'core HUD base font size (#5334)').toBeGreaterThanOrEqual(14);
    expect(hostLineRatio, 'core HUD line-height ratio (#5334)').toBeGreaterThanOrEqual(1.4);
    expect(hostLineRatio, 'core HUD line-height ratio (#5334)').toBeLessThanOrEqual(1.6);

    const badges = [...root.querySelectorAll<HTMLElement>('.aw-badge')];
    expect(badges.map((b) => b.dataset.status).sort()).toEqual(['ok', 'over', 'warn']);
    for (const badge of badges) {
      expect(
        parseFloat(getComputedStyle(badge).fontSize),
        `.aw-badge[data-status="${badge.dataset.status}"] font size (#5334)`,
      ).toBeGreaterThanOrEqual(11);
    }

    // Collapsed Ring & Time panels + dismissed first-run notice.
    for (const btn of root.querySelectorAll<HTMLButtonElement>('button.aw-collapse')) btn.click();
    root
      .querySelector<HTMLButtonElement>(
        '[data-panel="telemetry-notice"] button[data-action="dismiss"]',
      )
      ?.click();
    ui.flush();
    auditOverlay(root, 'collapsed');

    // Clean view (H) leaves only the keyboard-reachable Show UI restore pill.
    await userEvent.keyboard('h');
    auditOverlay(root, 'clean-view');
    const restore = root.querySelector<HTMLButtonElement>('.aw-restore') as HTMLButtonElement;
    expect(restore.hidden).toBe(false);
    await userEvent.keyboard('h');
  });

  it('passes in release mode and scales cleanly at --aw-scale 0.75 and 2.0', () => {
    const { root, ui } = mountFake({
      dev: false,
      telemetry: true,
      gpc: false,
      arrival: 'shared',
      storage: memoryStorage(),
    });
    ui.flush();
    auditOverlay(root, 'release-1x');

    const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
    const baseSize = parseFloat(getComputedStyle(host).fontSize);
    host.style.setProperty('--aw-scale', '0.75');
    expect(parseFloat(getComputedStyle(host).fontSize)).toBeLessThan(baseSize);
    auditOverlay(root, 'release-0.75x');

    host.style.setProperty('--aw-scale', '2');
    expect(parseFloat(getComputedStyle(host).fontSize)).toBeGreaterThan(baseSize * 1.8);
    auditOverlay(root, 'release-2x');
  });

  it('keeps panels non-overlapping and inside the viewport on mobile (390x844) and narrow tablet (650x800)', async () => {
    const assertNoOverlap = (root: HTMLElement, width: number, height: number, label: string) => {
      const panels = [...root.querySelectorAll<HTMLElement>('.aw-panel')].filter(
        (el) => el.dataset.panel !== 'reticle' && isVisible(el),
      );
      expect(panels.length, `${label}: expected visible panels`).toBeGreaterThanOrEqual(5);
      const boxes = panels.map((el) => ({
        id: el.dataset.panel ?? el.className,
        r: el.getBoundingClientRect(),
      }));
      for (const { id, r } of boxes) {
        expect(r.left, `${label}: ${id} clipped left`).toBeGreaterThanOrEqual(-1);
        expect(r.top, `${label}: ${id} clipped top`).toBeGreaterThanOrEqual(-1);
        expect(r.right, `${label}: ${id} clipped right`).toBeLessThanOrEqual(width + 1);
        expect(r.bottom, `${label}: ${id} clipped bottom`).toBeLessThanOrEqual(height + 1);
      }
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          if (!a || !b) continue;
          const ox = Math.max(0, Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left));
          const oy = Math.max(0, Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top));
          expect(
            ox > 1 && oy > 1,
            `${label}: ${a.id} overlaps ${b.id} by ${ox.toFixed(0)}x${oy.toFixed(0)}px`,
          ).toBe(false);
        }
      }
    };

    const origW = window.innerWidth;
    const origH = window.innerHeight;
    try {
      for (const [w, h, tag] of [
        [390, 844, 'mobile-390x844'],
        [650, 800, 'tablet-650x800'],
      ] as const) {
        await page.viewport(w, h);
        const { root, ui } = mountFake({
          dev: false,
          telemetry: true,
          gpc: false,
          arrival: 'shared',
          storage: memoryStorage(),
          copyText: () => Promise.reject(new Error('clipboard denied')),
        });
        root.style.cssText = `position:fixed;inset:0;width:${w}px;height:${h}px`;
        ui.update({
          survey: {
            kind: 'ground',
            sector: 'basnen-bi',
            material: 1,
            distanceM: 4.77,
          },
        });
        ui.flush();
        assertNoOverlap(root, w, h, `${tag}-open`);
        auditOverlay(root, `${tag}-open`);

        // Clicking Share when clipboard copy rejects reveals `.aw-link`, which must stay inside
        // both its panel and the viewport (including at 650px).
        root.querySelector<HTMLButtonElement>('[data-panel="share"] .aw-share-btn')?.click();
        await new Promise((r) => setTimeout(r, 20));
        const sharePanel = root.querySelector<HTMLElement>('[data-panel="share"]') as HTMLElement;
        const shareLink = sharePanel.querySelector<HTMLInputElement>(
          '.aw-link',
        ) as HTMLInputElement;
        expect(shareLink.hidden).toBe(false);
        const spRect = sharePanel.getBoundingClientRect();
        const slRect = shareLink.getBoundingClientRect();
        expect(slRect.left, `${tag}: .aw-link overflows share left`).toBeGreaterThanOrEqual(
          spRect.left - 1,
        );
        expect(slRect.right, `${tag}: .aw-link overflows share right`).toBeLessThanOrEqual(
          spRect.right + 1,
        );
        expect(slRect.right, `${tag}: .aw-link overflows viewport`).toBeLessThanOrEqual(w + 1);
        assertNoOverlap(root, w, h, `${tag}-share-fallback`);

        root
          .querySelector<HTMLButtonElement>(
            '[data-panel="telemetry-notice"] button[data-action="dismiss"]',
          )
          ?.click();
        ui.flush();
        assertNoOverlap(root, w, h, `${tag}-dismissed`);
        auditOverlay(root, `${tag}-dismissed`);
        ui.destroy();
        root.remove();
      }

      // Short landscape mobile viewport (568x320): corner areas stay bounded inside the viewport,
      // non-overlapping, and scrollable so bottom controls (Mode/Time) remain reachable by touch.
      await page.viewport(568, 320);
      const { root, ui } = mountFake({
        dev: false,
        telemetry: true,
        gpc: false,
        arrival: 'shared',
        storage: memoryStorage(),
      });
      root.style.cssText = 'position:fixed;inset:0;width:568px;height:320px';
      ui.flush();
      const areas = [...root.querySelectorAll<HTMLElement>('.aw-area')].filter(isVisible);
      expect(areas.length).toBe(4);
      const areaBoxes = areas.map((el) => ({ cls: el.className, r: el.getBoundingClientRect() }));
      for (const { cls, r } of areaBoxes) {
        expect(r.left, `568x320: ${cls} left`).toBeGreaterThanOrEqual(-1);
        expect(r.top, `568x320: ${cls} top`).toBeGreaterThanOrEqual(-1);
        expect(r.right, `568x320: ${cls} right`).toBeLessThanOrEqual(569);
        expect(r.bottom, `568x320: ${cls} bottom`).toBeLessThanOrEqual(321);
      }
      for (let i = 0; i < areaBoxes.length; i++) {
        for (let j = i + 1; j < areaBoxes.length; j++) {
          const a = areaBoxes[i];
          const b = areaBoxes[j];
          if (!a || !b) continue;
          const ox = Math.max(0, Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left));
          const oy = Math.max(0, Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top));
          expect(ox > 1 && oy > 1, `568x320: ${a.cls} overlaps ${b.cls}`).toBe(false);
        }
      }
      const modeBtn = root.querySelector<HTMLButtonElement>('[data-panel="mode"] button');
      expect(modeBtn).not.toBeNull();
      modeBtn?.scrollIntoView();
      const mbRect = modeBtn?.getBoundingClientRect() as DOMRect;
      expect(mbRect.top, '568x320: Mode button reachable top').toBeGreaterThanOrEqual(0);
      expect(mbRect.bottom, '568x320: Mode button reachable bottom').toBeLessThanOrEqual(321);
    } finally {
      await page.viewport(origW, origH);
    }
    expect(UI_CSS).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  it('passes WCAG 2.2 AA across active fly chips, perf-hud quality bar, survey, atlas, and keyboard focus (#184)', () => {
    const { root, ui, panel } = mountFake({
      dev: true,
      explore: true,
      adjustFlySpeedDecade: () => {},
      getQualityInfo: () => ({ quality: 'high', width: 2560, height: 1440, dpr: 2 }),
      setQuality: () => {},
      initial: fakeState({
        mode: 'fly',
        altitudeM: 2_450,
        speedMps: 420,
        flySpeedLog10: 3,
        survey: {
          kind: 'ground',
          sector: 'basnen-bi',
          material: 1,
          distanceM: 420,
          feature: { ref: { i: 0, j: 0, id: 7 }, kind: 'ridge', nameSeed: 42, discovered: true },
        },
        atlas: {
          ringKey: 'brightwater-test',
          sectorsVisited: 3,
          entries: [
            {
              ref: { i: 0, j: 0, id: 7 },
              kind: 'ridge',
              nameSeed: 42,
              pos: { ts0: 10, s: 12, u: 0, h: 120 },
              atMs: Date.now(),
              how: 'surveyed',
            },
          ],
          waypoints: [
            {
              id: 1,
              feature: { i: 0, j: 0, id: 7 },
              label: 'Sunspire Ridge',
              pos: { ts0: 10, s: 12, u: 0, h: 120 },
            },
          ],
        },
      }),
    });
    ui.sink.write([
      hist('render', frameMetric('render'), 2.1),
      hist('render', gpuPassMetric('sky'), 1.2),
    ]);
    ui.flush();

    // Open perf-hud, select the sky pass sparkline, and expand Fly Speed & Hop controls.
    ui.toggleHud(true);
    ui.flush();
    panel('perf-hud').querySelector<HTMLButtonElement>('.aw-name')?.click();
    panel('mode').querySelector<HTMLButtonElement>('[data-role="fly-tools-toggle"]')?.click();
    ui.flush();

    // Verify all newly expanded interactive panels satisfy WCAG 2.2 AA (targets, ARIA, contrast).
    auditOverlay(root, 'fly+hud+explore');

    // Keyboard reachability across visible buttons in mode and perf-hud panels.
    const focusTargets = [
      panel('mode').querySelector<HTMLButtonElement>('button[data-speed-step="1"]'),
      panel('mode').querySelector<HTMLButtonElement>('button[data-hop="ridge-2km"]'),
      panel('perf-hud').querySelector<HTMLButtonElement>('button[data-quality="low"]'),
      panel('perf-hud').querySelector<HTMLButtonElement>('button.aw-hud-copy'),
    ];
    for (const btn of focusTargets) {
      expect(btn).not.toBeNull();
      btn?.focus();
      expect(document.activeElement).toBe(btn);
    }

    // Also open the Atlas drawer and re-audit contrast/ARIA/target sizes.
    const atlasToggle = root.querySelector<HTMLButtonElement>(
      '[data-panel="atlas"] button[aria-expanded], [data-panel="atlas"] .aw-collapse',
    );
    atlasToggle?.click();
    ui.flush();
    auditOverlay(root, 'fly+hud+atlas-open');
  });

  it('keeps ring-picker Keep view toggle WCAG 2.2 AA compliant across scales and within frame budget (#179)', async () => {
    const { root, ui, panel } = mountFake({
      storage: memoryStorage(),
      switchPreset: () => {},
    });
    const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
    const keepView = panel('ring-picker').querySelector<HTMLInputElement>(
      'input[data-role="keep-view"]',
    );
    expect(keepView?.checked).toBe(true);
    ui.flush();
    auditOverlay(root, 'keep-view-1x');

    host.style.setProperty('--aw-scale', '0.75');
    auditOverlay(root, 'keep-view-0.75x');
    host.style.removeProperty('--aw-scale');

    const n = 20;
    const base = fakeState();
    const m = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          ui.update({
            ring: { ...base.ring, ringClass: i % 2 === 0 ? 'class-a' : 'class-b' },
            dayFraction: (i * 0.05) % 1,
          });
          ui.flush();
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawMs = m.ms / n;
    const normMs = m.normalisedMs / n;
    console.log(
      `[ui ring-picker keep-view] raw=${rawMs.toFixed(3)} ms, norm=${normMs.toFixed(3)} ms/update (runner ${m.runnerFactor.toFixed(2)}x)`,
    );
    // Real budget: < 1 ms/frame (and < 0.2 ms/panel); CI asserts 10x per AGENTS.md rule 9.
    expect(normMs).toBeLessThan(10);
  });

  it('passes WCAG 2.2 AA contrast at both sceneLuminance: 0 and sceneLuminance: 1 across scales (#166)', () => {
    const { root, ui } = mountFake({
      dev: true,
      telemetry: true,
      gpc: false,
      arrival: 'fresh',
      storage: memoryStorage(),
    });
    ui.sink.write([
      hist('render', frameMetric('render'), 2.6),
      hist('sim', tickMetric('sim'), 2.5),
      hist('render', gpuPassMetric('sky'), 1.1),
      { k: 'error', th: 'render', t: Date.now(), msg: 'GPUValidationError: test' },
    ]);
    const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;

    for (const [lum, expectedAlpha] of [
      [0, '0.76'],
      [1, '0.88'],
    ] as const) {
      ui.update({ sceneLuminance: lum });
      ui.flush();
      expect(host.style.getPropertyValue('--aw-bg-alpha')).toBe(expectedAlpha);
      auditOverlay(root, `scrim-lum-${lum}-1x`);
      host.style.setProperty('--aw-scale', '0.75');
      auditOverlay(root, `scrim-lum-${lum}-0.75x`);
      host.style.setProperty('--aw-scale', '2');
      auditOverlay(root, `scrim-lum-${lum}-2x`);
      host.style.removeProperty('--aw-scale');
    }
  });
});
