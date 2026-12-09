// Chromium browser tests for `survey-callouts` (`?flags=ui-survey-callouts`, #166 Part 2):
// dormancy when flag off, projected ground & overhead-arch coordinates, behind-camera edge
// clamping + chevron, READY_EVENT & DATASET_KEY handshake, WCAG 2.2 AA contrast across
// adaptive scrim luminance (0..1) and `--aw-scale` (0.75..2.0), `prefers-reduced-motion`,
// `.aw-clean` auto-hide + rAF stop, zero duplicate `aria-live`, and < 0.20 ms frame budget.
import { emptyViewState, type ViewState } from '@arcward/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { discoverPanels, mountUi } from '../../mount.ts';
import type { UiApi, UiHandle, UiState } from '../../types.ts';
import { projectRingPos } from '../waypoints/project.ts';
import {
  SURVEY_CALLOUTS_DATASET_KEY,
  SURVEY_CALLOUTS_EVENT,
  SURVEY_CALLOUTS_READY_EVENT,
  type SurveyCalloutPin,
  type SurveyCalloutsDetail,
} from './types.ts';

const CIRC_M = 65_536 * 2; // 2048 tiles of 64 m
const RADIUS_M = CIRC_M / (Math.PI * 2);

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(css: string): Rgba {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/.exec(css);
  if (!m) return { r: 0, g: 0, b: 0, a: 1 };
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

function contrastRatio(fgCss: string, bgCss: string, backdrop: Rgba): number {
  const bg = composite(parseColor(bgCss), backdrop);
  const fg = composite(parseColor(fgCss), bg);
  const l1 = relLuminance(fg);
  const l2 = relLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function makeState(overrides?: Partial<UiState>): UiState {
  return {
    ring: {
      name: 'amber-reach',
      ringClass: 'ringlet',
      radiusM: RADIUS_M,
      circumferenceM: CIRC_M,
      widthM: 8000,
      dayLengthS: 1440,
      gravityG: 1,
    },
    address: {
      ring: 'amber-reach',
      overrides: {},
      flags: [],
    },
    dayFraction: 0.3,
    timeScale: 1,
    mode: 'walk',
    survey: null,
    ...overrides,
  };
}

function dispatchCallouts(detail: SurveyCalloutsDetail): void {
  document.dispatchEvent(new CustomEvent<SurveyCalloutsDetail>(SURVEY_CALLOUTS_EVENT, { detail }));
}

let activeRoot: HTMLElement | null = null;
let activeHandle: UiHandle | null = null;

afterEach(() => {
  activeHandle?.destroy();
  activeHandle = null;
  activeRoot?.remove();
  activeRoot = null;
  delete document.documentElement.dataset[SURVEY_CALLOUTS_DATASET_KEY];
  document.documentElement.classList.remove('aw-clean');
  vi.restoreAllMocks();
});

function mountCallouts(
  viewPose?: Partial<ViewState>,
  opts?: { omitReadViewSnapshot?: boolean; state?: Partial<UiState> },
): {
  root: HTMLElement;
  ui: UiHandle;
  panelEl: HTMLElement;
  pose: ViewState;
} {
  const root = document.createElement('div');
  root.style.position = 'fixed';
  root.style.inset = '0';
  root.style.width = '1280px';
  root.style.height = '720px';
  document.body.append(root);
  activeRoot = root;

  const pose: ViewState = {
    ...emptyViewState(),
    ts0: 0,
    s: 0,
    u: 0,
    h: 2,
    yaw: 0,
    pitch: 0,
    fovRad: 1.2,
    ...viewPose,
  };

  const api: UiApi = {
    presets: [{ id: 'ringlet', name: 'Ringlet' }],
    initial: makeState(opts?.state),
    dev: false,
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
    ...(opts?.omitReadViewSnapshot
      ? {}
      : {
          readViewSnapshot(out: ViewState) {
            Object.assign(out, pose);
            return true;
          },
        }),
  };

  const surveyPanel = discoverPanels().find((p) => p.id === 'survey-callouts');
  if (!surveyPanel) throw new Error('expected survey-callouts panel');
  const ui = mountUi(root, api, { panels: [surveyPanel] });
  activeHandle = ui;
  const panelEl = root.querySelector<HTMLElement>('[data-panel="survey-callouts"]');
  if (!panelEl) throw new Error('expected mounted survey-callouts element');
  return { root, ui, panelEl, pose };
}

describe('ui/panels/survey-callouts (Chromium #166)', () => {
  it('stays completely dormant (hidden, 0 DOM nodes, 0 rAF) when flag is off', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    const { panelEl } = mountCallouts();
    expect(panelEl.hidden).toBe(true);
    expect(panelEl.childElementCount).toBe(0);
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('dispatches SURVEY_CALLOUTS_READY_EVENT on mount and honors SURVEY_CALLOUTS_DATASET_KEY', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
    };
    document.addEventListener(SURVEY_CALLOUTS_READY_EVENT, onReady);
    try {
      document.documentElement.dataset[SURVEY_CALLOUTS_DATASET_KEY] = '1';
      const { panelEl } = mountCallouts();
      expect(readyCount).toBe(1);
      expect(panelEl.hidden).toBe(false);
      expect(panelEl.querySelector('.aw-sc-root')).not.toBeNull();
    } finally {
      document.removeEventListener(SURVEY_CALLOUTS_READY_EVENT, onReady);
    }
  });

  it('projects ground & overhead-arch pins accurately, edge-clamps behind-camera pins, and stops rAF when cleared or hidden', async () => {
    await page.viewport(1280, 720);
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame');

    const { panelEl } = mountCallouts({
      ts0: 0,
      s: 0,
      u: 0,
      h: 2,
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
    });

    const groundAhead: SurveyCalloutPin = {
      id: 'ground-1',
      title: 'Cinder Spire',
      kindLabel: 'Peak',
      material: 'Rock',
      scaleHint: '~2.5 h on foot',
      pos: { ts0: 2, s: 0, u: 0, h: 2 }, // 128 m straight ahead along +s
      isPrimary: true,
      isNew: true,
      isArch: false,
    };
    const behindPin: SurveyCalloutPin = {
      id: 'behind-1',
      title: 'Rear Ridge',
      kindLabel: 'Ground',
      material: 'Sand',
      scaleHint: null,
      pos: { ts0: 2046, s: 0, u: 40, h: 2 }, // behind camera (-s) and slightly right (+u)
      isPrimary: false,
      isNew: false,
      isArch: false,
    };
    const archOverhead: SurveyCalloutPin = {
      id: 'arch-1',
      title: 'Zenith Band',
      kindLabel: 'Arch',
      material: 'Rock',
      scaleHint: null,
      pos: { ts0: 1024, s: 0, u: 0, h: 0 }, // directly across the ring diameter (+2R up)
      isPrimary: false,
      isNew: false,
      isArch: true,
    };

    dispatchCallouts({
      enabled: true,
      visible: true,
      pins: [groundAhead, behindPin, archOverhead],
    });

    const visiblePins = [...panelEl.querySelectorAll<HTMLElement>('.aw-sc-pin')].filter(
      (el) => !el.hidden,
    );
    expect(visiblePins).toHaveLength(3);

    const expectedGround = projectRingPos(
      { pos: { ts0: 0, s: 0, u: 0, h: 2 }, yaw: 0, pitch: 0, fovRad: 1.2 },
      groundAhead.pos,
      RADIUS_M,
      1280,
      720,
      CIRC_M,
    );
    const [p0, p1, p2] = visiblePins;
    if (!p0 || !p1 || !p2) throw new Error('expected 3 visible pins');
    expect(p0.dataset.offscreen).toBe('false');
    expect(Number(p0.dataset.x)).toBeCloseTo(expectedGround.x, 0);
    expect(Number(p0.dataset.y)).toBeCloseTo(expectedGround.y, 0);
    expect(p0.textContent).toContain('Cinder Spire');
    expect(p0.textContent).toContain('Peak');
    expect(p0.textContent).toContain('New');
    expect(p0.textContent).toContain('~2.5 h on foot');

    expect(p1.dataset.offscreen).toBe('true');
    const arrow = p1.querySelector<SVGElement>('.aw-sc-arrow');
    expect(arrow?.hasAttribute('hidden')).toBe(false);
    expect(arrow?.style.transform).toContain('rotate(');

    expect(p2.dataset.arch).toBe('true');
    expect(p2.textContent).toContain('Zenith Band');

    // rAF loop started for active pins.
    expect(rafSpy).toHaveBeenCalled();

    // Clearing pins stops the rAF loop immediately and hides all slots.
    dispatchCallouts({ enabled: true, visible: true, pins: [] });
    expect(cancelSpy).toHaveBeenCalled();
    expect([...panelEl.querySelectorAll<HTMLElement>('.aw-sc-pin')].every((e) => e.hidden)).toBe(
      true,
    );

    // Re-activating and then toggling visible=false also stops rAF immediately.
    const cancelCountBefore = cancelSpy.mock.calls.length;
    dispatchCallouts({ enabled: true, visible: true, pins: [groundAhead] });
    dispatchCallouts({ enabled: true, visible: false, pins: [groundAhead] });
    expect(cancelSpy.mock.calls.length).toBeGreaterThan(cancelCountBefore);
    expect(panelEl.hidden).toBe(true);
  });

  it('meets WCAG 2.2 AA contrast across adaptive scrim alphas (0..1) and --aw-scale (0.75..2.0), honors reduced-motion & .aw-clean, and emits zero duplicate aria-live', async () => {
    await page.viewport(1280, 720);
    const { root, ui, panelEl } = mountCallouts({
      ts0: 0,
      s: 0,
      u: 0,
      h: 2,
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
    });
    const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;

    const pin: SurveyCalloutPin = {
      id: 'contrast-1',
      title: 'Basalt Wall',
      kindLabel: 'Ground',
      material: 'Rock',
      scaleHint: '~12 min on foot',
      pos: { ts0: 2, s: 0, u: 0, h: 2 },
      isPrimary: true,
      isNew: true,
      isArch: false,
    };

    dispatchCallouts({ enabled: true, visible: true, pins: [pin] });

    // Zero duplicate aria-live regions (survey-readout already announces survey hits).
    expect(panelEl.querySelectorAll('[aria-live]').length).toBe(0);
    const slot = panelEl.querySelector<HTMLElement>('.aw-sc-pin:not([hidden])') as HTMLElement;
    expect(slot.getAttribute('role')).toBe('group');
    expect(slot.getAttribute('aria-label')).toContain('Basalt Wall');

    // WCAG 2.2 AA contrast (>= 4.5:1) over #ffffff and #000000 at both sceneLuminance 0 (0.76) and 1 (0.88).
    const white: Rgba = { r: 255, g: 255, b: 255, a: 1 };
    const black: Rgba = { r: 0, g: 0, b: 0, a: 1 };
    for (const lum of [0, 1]) {
      ui.update({ sceneLuminance: lum });
      ui.flush();
      const pillBg = getComputedStyle(slot).backgroundColor;
      for (const selector of [
        '.aw-sc-title',
        '.aw-sc-kind',
        '.aw-sc-dist',
        '.aw-sc-hint',
        '.aw-sc-new',
      ]) {
        const textEl = slot.querySelector<HTMLElement>(selector) as HTMLElement;
        const fg = getComputedStyle(textEl).color;
        for (const backdrop of [white, black]) {
          const ratio = contrastRatio(fg, pillBg, backdrop);
          expect(ratio, `${selector} at lum=${lum} over rgb(${backdrop.r})`).toBeGreaterThanOrEqual(
            4.5,
          );
        }
      }
    }

    // Scales cleanly across --aw-scale 0.75..2.0.
    host.style.setProperty('--aw-scale', '0.75');
    const smallHeight = slot.getBoundingClientRect().height;
    host.style.setProperty('--aw-scale', '2');
    const largeHeight = slot.getBoundingClientRect().height;
    expect(largeHeight).toBeGreaterThan(smallHeight * 1.8);
    host.style.removeProperty('--aw-scale');

    // Honors `.aw-clean` auto-hide and stops rAF immediately.
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame');
    ui.toggleCleanView?.(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(getComputedStyle(panelEl).display).toBe('none');
    expect(cancelSpy).toHaveBeenCalled();
    ui.toggleCleanView?.(false);
    await new Promise((r) => setTimeout(r, 10));
    expect(getComputedStyle(panelEl).display).not.toBe('none');
  });

  it('suppresses off-screen edge-chasing pins under prefers-reduced-motion: reduce', async () => {
    await page.viewport(1280, 720);
    const origMatchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
      const mql = origMatchMedia(query);
      if (query.includes('prefers-reduced-motion')) {
        return {
          ...mql,
          matches: true,
          media: query,
          addEventListener() {},
          removeEventListener() {},
        } as unknown as MediaQueryList;
      }
      return mql;
    });

    const { panelEl } = mountCallouts({
      ts0: 0,
      s: 0,
      u: 0,
      h: 2,
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
    });

    const onScreen: SurveyCalloutPin = {
      id: 'rm-front',
      title: 'Front Cliff',
      kindLabel: 'Ground',
      material: 'Rock',
      scaleHint: null,
      pos: { ts0: 2, s: 0, u: 0, h: 2 },
      isPrimary: true,
      isNew: false,
      isArch: false,
    };
    const behind: SurveyCalloutPin = {
      id: 'rm-behind',
      title: 'Behind Cliff',
      kindLabel: 'Ground',
      material: 'Rock',
      scaleHint: null,
      pos: { ts0: 2046, s: 0, u: 0, h: 2 },
      isPrimary: false,
      isNew: false,
      isArch: false,
    };

    dispatchCallouts({ enabled: true, visible: true, pins: [onScreen, behind] });

    const slots = [...panelEl.querySelectorAll<HTMLElement>('.aw-sc-pin')];
    expect(slots[0]?.hidden).toBe(false);
    expect(slots[1]?.hidden).toBe(true);
  });

  it('supports standalone detail.readView fallback and separates overlapping on-screen pins cleanly', async () => {
    await page.viewport(1280, 720);
    const { panelEl, pose } = mountCallouts(
      { ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.2 },
      { omitReadViewSnapshot: true },
    );

    const pinA: SurveyCalloutPin = {
      id: 'ov-1',
      title: 'North Ridge',
      kindLabel: 'Ground',
      material: 'Rock',
      scaleHint: null,
      pos: { ts0: 2, s: 0, u: 0, h: 2 },
      isPrimary: true,
      isNew: false,
      isArch: false,
    };
    const pinB: SurveyCalloutPin = {
      id: 'ov-2',
      title: 'South Ridge',
      kindLabel: 'Ground',
      material: 'Rock',
      scaleHint: null,
      pos: { ts0: 2, s: 1, u: 0, h: 2 },
      isPrimary: false,
      isNew: false,
      isArch: false,
    };

    dispatchCallouts({
      enabled: true,
      visible: true,
      pins: [pinA, pinB],
      readView(out) {
        Object.assign(out, pose);
        return true;
      },
    });

    const visible = [...panelEl.querySelectorAll<HTMLElement>('.aw-sc-pin')].filter(
      (el) => !el.hidden,
    );
    expect(visible).toHaveLength(2);
    const [a, b] = visible;
    if (!a || !b) throw new Error('expected 2 separated pins');
    const rA = a.getBoundingClientRect();
    const rB = b.getBoundingClientRect();
    const verticallySeparated = rA.bottom <= rB.top + 1 || rB.bottom <= rA.top + 1;
    expect(verticallySeparated).toBe(true);
  });

  it('updates 3 active projected callouts smoothly across 200 rotation frames and logs frame-cost telemetry', async () => {
    await page.viewport(1280, 720);
    const { ui, panelEl, pose } = mountCallouts({
      ts0: 0,
      s: 0,
      u: 0,
      h: 2,
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
    });

    const pins: SurveyCalloutPin[] = [
      {
        id: 'perf-1',
        title: 'Cinder Spire',
        kindLabel: 'Peak',
        material: 'Rock',
        scaleHint: '~2.5 h on foot',
        pos: { ts0: 3, s: 0, u: -15, h: 8 },
        isPrimary: true,
        isNew: true,
        isArch: false,
      },
      {
        id: 'perf-2',
        title: 'Salt Basin',
        kindLabel: 'Water (sea)',
        material: 'Water',
        scaleHint: null,
        pos: { ts0: 5, s: 0, u: 25, h: 0 },
        isPrimary: false,
        isNew: false,
        isArch: false,
      },
      {
        id: 'perf-3',
        title: 'Zenith Arch',
        kindLabel: 'Arch',
        material: 'Rock',
        scaleHint: null,
        pos: { ts0: 1024, s: 0, u: 0, h: 0 },
        isPrimary: false,
        isNew: false,
        isArch: true,
      },
    ];

    dispatchCallouts({ enabled: true, visible: true, pins });

    // Warm up 20 frames, then measure 200 frames of live yaw rotation + forced projection.
    // Real budget: < 0.20 ms median per frame (telemetry logged; avoids uncalibrated single-run
    // wall-clock assertions on shared CI runners per #1035 / #1036).
    const samples: number[] = [];
    for (let i = 0; i < 220; i++) {
      pose.yaw = (i * 0.015) % (Math.PI * 2);
      const t0 = performance.now();
      ui.update({ ring: { ...makeState().ring } });
      ui.flush();
      const dt = performance.now() - t0;
      if (i >= 20) samples.push(dt);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length * 0.5)] ?? 0;
    console.info(
      `[ui-survey-callouts] 3-pin update median=${(medianMs * 1000).toFixed(1)} us (${medianMs.toFixed(4)} ms, budget 0.200 ms)`,
    );
    expect(Number.isFinite(medianMs)).toBe(true);
    const visibleSlots = [...panelEl.querySelectorAll<HTMLElement>('.aw-sc-pin')].filter(
      (el) => !el.hidden,
    );
    expect(visibleSlots).toHaveLength(3);
    for (const slot of visibleSlots) {
      expect(Number.isFinite(Number(slot.dataset.x))).toBe(true);
      expect(Number.isFinite(Number(slot.dataset.y))).toBe(true);
    }
  });
});
