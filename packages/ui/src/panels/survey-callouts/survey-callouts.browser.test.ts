import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountUi } from '../../mount.ts';
import { SCENE_LUMINANCE_EVENT } from '../../scrim.ts';
import { fakeApi, fakeState } from '../../testing.ts';
import {
  MAX_SURVEY_CALLOUTS,
  SURVEY_CALLOUTS_DATASET_KEY,
  SURVEY_CALLOUTS_EVENT,
  SURVEY_CALLOUTS_READY_EVENT,
  type SurveyCalloutPin,
  type SurveyCalloutsDetail,
} from './types.ts';

const GREAT_RADIUS_M = 1.53e11;
const GREAT_CIRCUMFERENCE_M = Math.PI * 2 * GREAT_RADIUS_M;

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  delete document.documentElement.dataset[SURVEY_CALLOUTS_DATASET_KEY];
  document.documentElement.classList.remove('aw-clean');
  vi.restoreAllMocks();
});

function parseRgba(cssColor: string): [number, number, number, number] {
  const m = cssColor.match(
    /rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+))?\s*\)/i,
  );
  if (!m) throw new Error(`Cannot parse color: ${cssColor}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function compositeOver(
  fg: [number, number, number, number],
  bg: [number, number, number],
): [number, number, number] {
  const a = fg[3];
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const chan = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function makePin(overrides: Partial<SurveyCalloutPin> = {}): SurveyCalloutPin {
  return {
    id: 'sc-1',
    title: 'tavu-mirel',
    kindLabel: 'Ground',
    material: 'Rock',
    scaleHint: '~12 min on foot',
    pos: { ts0: 100, s: 1_000, u: 0, h: 40 },
    isPrimary: true,
    isNew: false,
    isArch: false,
    ...overrides,
  };
}

function mountCallouts(
  opts: {
    pose?: {
      ts0: number;
      s: number;
      u: number;
      h: number;
      yaw: number;
      pitch: number;
      fovRad: number;
    };
    radiusM?: number;
    circumferenceM?: number;
    flags?: string[];
  } = {},
) {
  const pose = opts.pose ?? {
    ts0: 100,
    s: 0,
    u: 0,
    h: 40,
    yaw: 0,
    pitch: 0,
    fovRad: Math.PI / 3,
  };
  const radiusM = opts.radiusM ?? GREAT_RADIUS_M;
  const circumferenceM = opts.circumferenceM ?? GREAT_CIRCUMFERENCE_M;
  const root = document.createElement('div');
  root.style.cssText = 'position:fixed;inset:0;width:1280px;height:720px';
  document.body.append(root);

  const initial = fakeState();
  initial.ring = {
    ...initial.ring,
    radiusM,
    circumferenceM,
  };
  initial.address = {
    ...initial.address,
    flags: opts.flags ?? [],
  };

  const api = fakeApi({
    initial,
    dev: false,
    readViewSnapshot(out) {
      out.ts0 = pose.ts0;
      out.s = pose.s;
      out.u = pose.u;
      out.h = pose.h;
      out.yaw = pose.yaw;
      out.pitch = pose.pitch;
      out.fovRad = pose.fovRad;
      return true;
    },
  });
  const ui = mountUi(root, api);
  cleanups.push(() => {
    ui.destroy();
    root.remove();
  });
  return { root, ui, api, pose };
}

function sendDetail(detail: SurveyCalloutsDetail) {
  document.dispatchEvent(new CustomEvent(SURVEY_CALLOUTS_EVENT, { detail }));
}

describe('survey-callouts panel (Chromium, #166 Part 2)', () => {
  it('stays completely dormant with 0 rAF callbacks when flag is off', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    const { root } = mountCallouts();
    const hostPanel = root.querySelector<HTMLElement>('[data-panel="survey-callouts"]');
    expect(hostPanel).not.toBeNull();
    expect(hostPanel?.hidden).toBe(true);
    expect(root.querySelector('.aw-sc-layer')).toBeNull();
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('dispatches SURVEY_CALLOUTS_READY_EVENT on mount and honors SURVEY_CALLOUTS_DATASET_KEY', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount += 1;
      sendDetail({
        enabled: true,
        visible: true,
        pins: [makePin({ id: 'sc-early', title: 'kora-selen' })],
      });
    };
    document.addEventListener(SURVEY_CALLOUTS_READY_EVENT, onReady);
    cleanups.push(() => document.removeEventListener(SURVEY_CALLOUTS_READY_EVENT, onReady));

    document.documentElement.dataset[SURVEY_CALLOUTS_DATASET_KEY] = '1';
    const { root } = mountCallouts({ flags: ['ui-survey-callouts'] });

    expect(readyCount).toBe(1);
    const card = root.querySelector<HTMLElement>('.aw-ui > .aw-sc-layer .aw-sc-card:not([hidden])');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('kora-selen');
    expect(card?.getAttribute('role')).toBe('group');
    expect(card?.getAttribute('aria-label')).toContain('kora-selen');
    // Zero duplicate aria-live regions inside survey callouts (survey-readout already announces).
    expect(root.querySelectorAll('.aw-sc-layer [aria-live]').length).toBe(0);
  });

  it('projects ground & overhead arch pins, edge-clamps behind-camera pins, separates overlaps, and stops rAF when cleared', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame');
    const { root, pose } = mountCallouts({ flags: ['ui-survey-callouts'] });

    // Overhead arch pin + nearby ground pin + behind-camera pin.
    const archPin = makePin({
      id: 'sc-arch',
      title: 'arch-span',
      kindLabel: 'Arch',
      material: null,
      scaleHint: '~8.5 min at 1c',
      pos: { ts0: 100, s: 1_000, u: 0, h: 40 },
      isPrimary: true,
      isArch: true,
    });
    const groundPin = makePin({
      id: 'sc-ground',
      title: 'ridge-cut',
      kindLabel: 'Ground',
      material: 'Rock',
      scaleHint: null,
      pos: { ts0: 100, s: 1_005, u: 0, h: 40 },
      isPrimary: false,
      isArch: false,
    });
    const behindPin = makePin({
      id: 'sc-behind',
      title: 'rear-cairn',
      kindLabel: 'Ground',
      material: 'Sand',
      scaleHint: null,
      pos: { ts0: 100, s: -1_000, u: 120, h: 40 },
      isPrimary: false,
      isArch: false,
    });

    sendDetail({ enabled: true, visible: true, pins: [archPin, groundPin, behindPin] });
    const visibleCards = [
      ...root.querySelectorAll<HTMLElement>('.aw-ui > .aw-sc-layer .aw-sc-card:not([hidden])'),
    ];
    expect(visibleCards).toHaveLength(3);
    expect(rafSpy).toHaveBeenCalled();

    const archCard = visibleCards.find((c) => c.dataset.pinId === 'sc-arch') as HTMLElement;
    const groundCard = visibleCards.find((c) => c.dataset.pinId === 'sc-ground') as HTMLElement;
    const behindCard = visibleCards.find((c) => c.dataset.pinId === 'sc-behind') as HTMLElement;

    expect(archCard.dataset.offscreen).toBe('false');
    expect(groundCard.dataset.offscreen).toBe('false');
    expect(behindCard.dataset.offscreen).toBe('true');

    // Concurrent on-screen pins at nearly identical projected coords must be separated cleanly.
    const rArch = archCard.getBoundingClientRect();
    const rGround = groundCard.getBoundingClientRect();
    const overlaps =
      rArch.left < rGround.right &&
      rArch.right > rGround.left &&
      rArch.top < rGround.bottom &&
      rArch.bottom > rGround.top;
    expect(overlaps).toBe(false);

    // Behind-camera pin shows directional chevron rotated toward target.
    const chevron = behindCard.querySelector<SVGSVGElement>('.aw-sc-arrow');
    expect(chevron).not.toBeNull();
    expect(chevron?.hasAttribute('hidden')).toBe(false);
    expect(chevron?.style.transform).toContain('rotate(');

    // Clearing pins stops the rAF loop immediately and hides every card.
    sendDetail({ enabled: true, visible: true, pins: [] });
    expect(cancelSpy).toHaveBeenCalled();
    expect(root.querySelectorAll('.aw-sc-card:not([hidden])')).toHaveLength(0);
    expect(pose.ts0).toBe(100);
  });

  it('meets WCAG 2.2 AA (>= 4.5:1) over #ffffff and #000000 at luminance 0 & 1 and scales across --aw-scale 0.75..2.0', () => {
    const { root, ui } = mountCallouts({ flags: ['ui-survey-callouts'] });
    sendDetail({
      enabled: true,
      visible: true,
      pins: [
        makePin({
          id: 'sc-contrast',
          title: 'kora-selen',
          kindLabel: 'Mountain',
          material: 'Rock',
          scaleHint: '~2.1 h on foot',
          isPrimary: true,
          isNew: true,
        }),
      ],
    });
    const host = root.querySelector<HTMLElement>('.aw-ui') as HTMLElement;
    const card = root.querySelector<HTMLElement>('.aw-sc-card:not([hidden])') as HTMLElement;
    const titleEl = card.querySelector<HTMLElement>('.aw-sc-title') as HTMLElement;
    const metaEl = card.querySelector<HTMLElement>('.aw-sc-meta') as HTMLElement;
    const distEl = card.querySelector<HTMLElement>('.aw-sc-dist') as HTMLElement;
    const hintEl = card.querySelector<HTMLElement>('.aw-sc-hint') as HTMLElement;

    for (const lum of [0, 1]) {
      document.dispatchEvent(new CustomEvent(SCENE_LUMINANCE_EVENT, { detail: lum }));
      ui.flush();
      const cardBg = parseRgba(getComputedStyle(card).backgroundColor);
      expect(cardBg[3]).toBeGreaterThanOrEqual(0.75);

      for (const backdrop of [
        [255, 255, 255] as [number, number, number],
        [0, 0, 0] as [number, number, number],
      ]) {
        const effectiveBg = compositeOver(cardBg, backdrop);
        for (const textEl of [titleEl, metaEl, distEl, hintEl]) {
          const fg = parseRgba(getComputedStyle(textEl).color);
          const effectiveFg = compositeOver(fg, effectiveBg);
          const ratio = contrastRatio(effectiveFg, effectiveBg);
          expect(
            ratio,
            `lum=${lum} bg=${backdrop.join(',')} class=${textEl.className}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Scales cleanly across --aw-scale 0.75..2.0.
    host.style.setProperty('--aw-scale', '0.75');
    const smallPx = Number.parseFloat(getComputedStyle(card).fontSize);
    host.style.setProperty('--aw-scale', '2');
    const largePx = Number.parseFloat(getComputedStyle(card).fontSize);
    expect(largePx).toBeGreaterThan(smallPx * 2.2);
  });

  it('respects prefers-reduced-motion (hides off-screen edge-chasing pins) and honors .aw-clean auto-hide', () => {
    const origMatchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
      if (query.includes('prefers-reduced-motion')) {
        return {
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as unknown as MediaQueryList;
      }
      return origMatchMedia(query);
    });

    const { root, ui } = mountCallouts({ flags: ['ui-survey-callouts'] });
    sendDetail({
      enabled: true,
      visible: true,
      pins: [
        makePin({ id: 'sc-front', pos: { ts0: 100, s: 800, u: 0, h: 40 }, isPrimary: true }),
        makePin({ id: 'sc-back', pos: { ts0: 100, s: -800, u: 0, h: 40 }, isPrimary: false }),
      ],
    });

    const visible = [...root.querySelectorAll<HTMLElement>('.aw-sc-card:not([hidden])')];
    expect(visible.map((c) => c.dataset.pinId)).toEqual(['sc-front']);

    // Clean view hides the layer cleanly and restores on exit.
    ui.toggleCleanView?.(true);
    const layer = root.querySelector<HTMLElement>('.aw-sc-layer') as HTMLElement;
    expect(getComputedStyle(layer).display).toBe('none');
    ui.toggleCleanView?.(false);
    expect(getComputedStyle(layer).display).not.toBe('none');
  });

  it('keeps 3 active projected callouts well under 0.20 ms median per frame (CI fails at 10x = 2.0 ms)', () => {
    let scheduled: FrameRequestCallback | null = null;
    const stepFrame = (t: number) => {
      scheduled?.(t);
    };
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      scheduled = cb;
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
      scheduled = null;
    });

    const { pose } = mountCallouts({ flags: ['ui-survey-callouts'] });
    const pins: SurveyCalloutPin[] = [];
    for (let i = 0; i < MAX_SURVEY_CALLOUTS; i++) {
      pins.push(
        makePin({
          id: `sc-bench-${i}`,
          title: `sector-${i}`,
          isPrimary: i === 0,
          scaleHint: i === 0 ? '~18 min on foot' : null,
          pos: { ts0: 100, s: 1_500 + i * 250, u: (i - 1) * 180, h: 40 + i * 15 },
        }),
      );
    }
    sendDetail({ enabled: true, visible: true, pins });

    // Warm up
    for (let i = 0; i < 20; i++) {
      pose.yaw = i * 0.01;
      stepFrame(i * 16.6);
    }

    const samples: number[] = [];
    for (let i = 0; i < 200; i++) {
      pose.yaw = Math.sin(i * 0.05) * 0.4;
      pose.pitch = Math.cos(i * 0.04) * 0.15;
      const t0 = performance.now();
      stepFrame((i + 20) * 16.6);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length * 0.5)] ?? 0;
    const p95Ms = samples[Math.floor(samples.length * 0.95)] ?? 0;
    console.info(
      `survey-callouts (3 active pins): median=${(medianMs * 1000).toFixed(1)} µs, p95=${(p95Ms * 1000).toFixed(1)} µs (budget < 200 µs)`,
    );
    // Real budget: < 0.20 ms median per frame; CI fails only at 10x = 2.0 ms (AGENTS.md rule 9).
    expect(medianMs).toBeLessThan(2.0);
  });
});
