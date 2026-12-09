import type { ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverPanels, mountUi } from '../../mount.ts';
import type { UiApi, UiState } from '../../types.ts';
import {
  ECHO_STONES_ACTION_EVENT,
  ECHO_STONES_DATASET_KEY,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
  type EchoStonesActionDetail,
  type EchoStonesPanelDetail,
  type UiEchoStoneItem,
} from './types.ts';

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: [number, number, number]): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2])
  );
}

function parseRgba(css: string): [number, number, number, number] {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/.exec(css);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function compositeOverWhite(rgba: [number, number, number, number]): [number, number, number] {
  const a = Math.min(1, Math.max(0, rgba[3]));
  return [rgba[0] * a + 255 * (1 - a), rgba[1] * a + 255 * (1 - a), rgba[2] * a + 255 * (1 - a)];
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const fg = compositeOverWhite(parseRgba(fgCss));
  const bg = compositeOverWhite(parseRgba(bgCss));
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const CIRC_M = 65_536 * 2;
const RADIUS_M = CIRC_M / (Math.PI * 2);

function makeState(): UiState {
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
      flags: ['echo-stones'],
    },
    dayFraction: 0.3,
    timeScale: 1,
    mode: 'walk',
    survey: null,
  };
}

let cleanupRoot: HTMLElement | null = null;
let cleanupHandle: { destroy(): void } | null = null;

afterEach(() => {
  cleanupHandle?.destroy();
  cleanupHandle = null;
  cleanupRoot?.remove();
  cleanupRoot = null;
  delete document.documentElement.dataset[ECHO_STONES_DATASET_KEY];
});

function mountTestUi(opts?: { viewPose?: Partial<ViewState>; omitApiReadView?: boolean }): {
  root: HTMLElement;
  exitLockCount: { count: number };
  releaseInputCount: { count: number };
} {
  const root = document.createElement('div');
  root.style.position = 'fixed';
  root.style.inset = '0';
  root.style.width = '1280px';
  root.style.height = '720px';
  document.body.append(root);
  cleanupRoot = root;

  const exitLockCount = { count: 0 };
  const releaseInputCount = { count: 0 };
  const viewPose = opts?.viewPose;

  const api: UiApi = {
    presets: [{ id: 'ringlet', name: 'Ringlet' }],
    initial: makeState(),
    dev: false,
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
    exitPointerLock() {
      exitLockCount.count++;
    },
    releaseGameInput() {
      releaseInputCount.count++;
    },
    ...(opts?.omitApiReadView
      ? {}
      : {
          readViewSnapshot(out: ViewState) {
            out.ts0 = viewPose?.ts0 ?? 0;
            out.s = viewPose?.s ?? 10;
            out.u = viewPose?.u ?? 0;
            out.h = viewPose?.h ?? 2;
            out.yaw = viewPose?.yaw ?? 0;
            out.pitch = viewPose?.pitch ?? 0;
            out.fovRad = viewPose?.fovRad ?? 1.2;
            out.tick = 1;
            out.timeS = 100;
            out.mode = 0;
            return true;
          },
        }),
  };

  const echoPanel = discoverPanels().find((p) => p.id === 'echo-stones');
  expect(echoPanel).toBeDefined();
  cleanupHandle = mountUi(root, api, { panels: echoPanel ? [echoPanel] : [] });
  return { root, exitLockCount, releaseInputCount };
}

function dispatchEcho(detail: EchoStonesPanelDetail): void {
  document.dispatchEvent(new CustomEvent(ECHO_STONES_EVENT, { detail }));
}

function makeStone(id: string, overrides: Partial<UiEchoStoneItem> = {}): UiEchoStoneItem {
  return {
    id,
    pos: { ts0: 0, s: 28, u: 0, h: 2 },
    timbre: 'crystal',
    cadence: 'beacon',
    phrase: {
      direction: 'spinward',
      subject: 'water',
      distance: '40m',
      glyph: 'wave',
    },
    label: 'Spinward · Fresh water · 40 m · [Wave]',
    patina: 0.15,
    distanceM: 18,
    direction: 'left',
    author: 'local',
    ...overrides,
  };
}

describe('ui/panels/echo-stones (Chromium)', () => {
  it('stays completely dormant until activated and emits ECHO_STONES_READY_EVENT on mount', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
    };
    document.addEventListener(ECHO_STONES_READY_EVENT, onReady);
    try {
      const { root } = mountTestUi();
      expect(readyCount).toBe(1);
      const panelEl = root.querySelector<HTMLElement>('.aw-p-echo-stones');
      expect(panelEl).not.toBeNull();
      expect(panelEl?.hidden).toBe(true);
      expect(panelEl?.childElementCount).toBe(0);
      expect(root.querySelector('.aw-echo-markers-layer')).toBeNull();
    } finally {
      document.removeEventListener(ECHO_STONES_READY_EVENT, onReady);
    }
  });

  it('activates immediately if ECHO_STONES_DATASET_KEY is already set before mountUi (#959)', () => {
    document.documentElement.dataset[ECHO_STONES_DATASET_KEY] = '1';
    const { root } = mountTestUi();
    const panelEl = root.querySelector<HTMLElement>('.aw-p-echo-stones');
    expect(panelEl?.hidden).toBe(false);
    expect(root.querySelector('.aw-echo-open-btn')).not.toBeNull();
  });

  it('renders proximity pill, directional chevron, synchronized Tier 1 transcript, press-to-play default, and standalone marker layer outside .aw-panel', () => {
    const { root } = mountTestUi({ omitApiReadView: true });
    const actions: EchoStonesActionDetail[] = [];
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<EchoStonesActionDetail>).detail);
    };
    document.addEventListener(ECHO_STONES_ACTION_EVENT, onAction);

    try {
      const stone = makeStone('echo-1', { direction: 'left', distanceM: 18 });
      dispatchEcho({
        active: true,
        stones: [stone],
        nearest: stone,
        totalCount: 1,
        maxCount: 24,
        playbackPolicy: 'manual',
        playback: null,
        readView(out) {
          out.ts0 = 0;
          out.s = 10;
          out.u = 0;
          out.h = 2;
          out.yaw = 0;
          out.pitch = 0;
          out.fovRad = 1.2;
          return true;
        },
      });

      // Marker layer MUST live directly on .aw-ui, NOT inside .aw-panel (backdrop-filter containing block).
      const layer = root.querySelector<HTMLElement>('.aw-echo-markers-layer');
      expect(layer).not.toBeNull();
      expect(layer?.parentElement?.classList.contains('aw-ui')).toBe(true);
      expect(layer?.closest('.aw-panel')).toBeNull();

      const visibleMarker = root.querySelector<HTMLButtonElement>(
        '.aw-echo-marker[data-echo-id="echo-1"]',
      );
      expect(visibleMarker?.hidden).toBe(false);

      const prox = root.querySelector<HTMLElement>('.aw-echo-proximity');
      expect(prox?.hidden).toBe(false);
      expect(prox?.querySelector('.aw-echo-dir')?.textContent).toBe('‹ LEFT');

      const playBtn = prox?.querySelector<HTMLButtonElement>('button[data-action="toggle-play"]');
      const policyBtn = prox?.querySelector<HTMLButtonElement>(
        'button[data-action="toggle-policy"]',
      );
      expect(playBtn?.textContent).toBe('Play Echo');
      expect(policyBtn?.getAttribute('aria-pressed')).toBe('false');
      expect(policyBtn?.textContent).toBe('Auto-play: Off');

      // Explicit press-to-play click dispatches play action
      playBtn?.click();
      // Opt-in auto-play toggle dispatches setPolicy
      policyBtn?.click();

      // Update with active playback -> shows full Tier 1 transcript inside aria-live="polite"
      dispatchEcho({
        active: true,
        stones: [stone],
        nearest: stone,
        totalCount: 1,
        maxCount: 24,
        playbackPolicy: 'auto',
        playback: {
          stoneId: stone.id,
          active: true,
          progress: 0.45,
          timbre: stone.timbre,
          cadence: stone.cadence,
          label: stone.label,
          direction: 'left',
          patina: stone.patina,
        },
      });

      const transcript = prox?.querySelector<HTMLElement>('.aw-echo-transcript');
      expect(transcript?.getAttribute('aria-live')).toBe('polite');
      expect(transcript?.textContent).toBe(stone.label);
      expect(playBtn?.textContent).toBe('Stop');
      playBtn?.click();

      expect(actions).toEqual([
        { type: 'play', id: 'echo-1' },
        { type: 'setPolicy', policy: 'auto' },
        { type: 'stop' },
      ]);

      // WCAG 2.2 AA contrast >= 4.5:1 on proximity transcript pill
      const proxStyle = getComputedStyle(prox as HTMLElement);
      const transStyle = getComputedStyle(transcript as HTMLElement);
      expect(contrastRatio(transStyle.color, proxStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );
    } finally {
      document.removeEventListener(ECHO_STONES_ACTION_EVENT, onAction);
    }
  });

  it('opens keyboard-accessible <dialog> composer with 4 timbres, 6 cadences, Preview Tone, closed Tier 1 phrase wheel, WCAG AA contrast, and Escape focus restore', () => {
    const { root, exitLockCount, releaseInputCount } = mountTestUi();
    const actions: EchoStonesActionDetail[] = [];
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<EchoStonesActionDetail>).detail);
    };
    document.addEventListener(ECHO_STONES_ACTION_EVENT, onAction);

    try {
      const stone = makeStone('echo-near');
      dispatchEcho({
        active: true,
        stones: [stone],
        nearest: stone,
        totalCount: 1,
        maxCount: 24,
      });

      const openBtn = root.querySelector<HTMLButtonElement>('.aw-echo-open-btn');
      openBtn?.focus();
      openBtn?.click();

      const dialog = root.querySelector<HTMLDialogElement>('.aw-echo-dialog');
      expect(dialog?.open).toBe(true);
      expect(exitLockCount.count).toBe(1);
      expect(releaseInputCount.count).toBe(1);

      // Zero free-text inputs anywhere in the composer
      expect(dialog?.querySelectorAll('input[type="text"], textarea').length).toBe(0);
      expect(dialog?.querySelectorAll('button[data-timbre]').length).toBe(4);
      expect(dialog?.querySelectorAll('button[data-cadence]').length).toBe(6);

      // WCAG 2.2 AA contrast >= 4.5:1 on composer dialog title & output preview
      const dlgBg = getComputedStyle(dialog as HTMLElement).backgroundColor;
      const titleFg = getComputedStyle(
        dialog?.querySelector('.aw-echo-dialog-title') as HTMLElement,
      ).color;
      expect(contrastRatio(titleFg, dlgBg)).toBeGreaterThanOrEqual(4.5);

      // Regression (#1294): primary CTAs keep accent styling over base `.aw-ui button` specificity.
      const playBtn = root.querySelector<HTMLButtonElement>('.aw-echo-play-btn');
      const submitBtn = dialog?.querySelector<HTMLButtonElement>('.aw-echo-submit');
      expect(playBtn).not.toBeNull();
      expect(submitBtn).not.toBeNull();
      const playStyle = getComputedStyle(playBtn as HTMLElement);
      const submitStyle = getComputedStyle(submitBtn as HTMLElement);
      expect(playStyle.borderTopColor).toBe('rgb(255, 200, 114)');
      expect(playStyle.backgroundColor).toBe('rgba(255, 200, 114, 0.24)');
      expect(submitStyle.borderTopColor).toBe('rgb(255, 200, 114)');
      expect(submitStyle.backgroundColor).toBe('rgba(255, 200, 114, 0.24)');
      expect(submitStyle.minHeight).toBe('36px');

      // Select brass + wonder, preview tone, adjust phrase wheel, place, remove nearest
      dialog?.querySelector<HTMLButtonElement>('button[data-timbre="brass"]')?.click();
      dialog?.querySelector<HTMLButtonElement>('button[data-cadence="wonder"]')?.click();
      dialog?.querySelector<HTMLButtonElement>('button[data-action="preview-tone"]')?.click();

      const subjSelect = dialog?.querySelector<HTMLSelectElement>('select[name="subject"]');
      if (subjSelect) {
        subjSelect.value = 'cascade';
        subjSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }

      dialog?.querySelector<HTMLButtonElement>('button[data-action="place"]')?.click();
      dialog?.querySelector<HTMLButtonElement>('button[data-action="remove-nearest"]')?.click();

      expect(actions).toEqual([
        { type: 'preview', timbre: 'brass', cadence: 'wonder' },
        {
          type: 'place',
          timbre: 'brass',
          cadence: 'wonder',
          phrase: {
            direction: 'here',
            subject: 'cascade',
            distance: 'near',
            glyph: 'compass',
          },
        },
        { type: 'remove', id: 'echo-near' },
      ]);

      // Closing dialog restores focus to trigger button
      dialog?.close();
      expect(dialog?.open).toBe(false);
      expect(document.activeElement).toBe(openBtn);
    } finally {
      document.removeEventListener(ECHO_STONES_ACTION_EVENT, onAction);
    }
  });

  it('meets < 0.20 ms active panel update budget (10x Rule 9 CI guard)', async () => {
    mountTestUi();
    const stones: UiEchoStoneItem[] = [];
    for (let i = 0; i < 8; i++) {
      stones.push(
        makeStone(`echo-b-${i}`, {
          pos: { ts0: 0, s: 18 + i * 4, u: (i - 4) * 3, h: 2 },
          distanceM: 8 + i * 4,
        }),
      );
    }
    // Warm up DOM
    dispatchEcho({
      active: true,
      stones,
      nearest: stones[0] ?? null,
      totalCount: 8,
      maxCount: 24,
      playback: {
        stoneId: 'echo-b-0',
        active: true,
        progress: 0.1,
        timbre: 'crystal',
        cadence: 'beacon',
        label: stones[0]?.label ?? '',
        direction: 'center',
        patina: 0.2,
      },
    });

    const iterations = 100;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < iterations; i++) {
          dispatchEcho({
            active: true,
            stones,
            nearest: stones[0] ?? null,
            totalCount: 8,
            maxCount: 24,
            playback: {
              stoneId: 'echo-b-0',
              active: true,
              progress: (i % 100) / 100,
              timbre: 'crystal',
              cadence: 'beacon',
              label: stones[0]?.label ?? '',
              direction: i % 2 === 0 ? 'left' : 'right',
              patina: 0.2,
            },
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const perUpdateRawMs = m.ms / iterations;
    const perUpdateNormMs = m.normalisedMs / iterations;
    console.info(
      `echo-stones panel update: raw=${perUpdateRawMs.toFixed(4)} ms norm=${perUpdateNormMs.toFixed(4)} ms/update (runner ${m.runnerFactor.toFixed(2)}x, budget < 0.20 ms)`,
    );
    // Real budget: 0.20 ms/update. CI fails only at 10x (2.0 ms) per AGENTS.md Rule 9.
    expect(perUpdateNormMs).toBeLessThan(2.0);
  });

  it('toggles aria-modal cleanly, does not steal focus when closed, and ignores clicks after idempotent destroy()', async () => {
    const { root } = mountTestUi();
    const otherBtn = document.createElement('button');
    otherBtn.textContent = 'External';
    root.append(otherBtn);

    const stone = makeStone('echo-modal-1');
    dispatchEcho({ active: true, stones: [stone], nearest: stone, totalCount: 1, maxCount: 24 });

    const openBtn = root.querySelector<HTMLButtonElement>('.aw-echo-open-btn');
    const playBtn = root.querySelector<HTMLButtonElement>('.aw-echo-play-btn');
    const dialog = root.querySelector<HTMLDialogElement>('.aw-echo-dialog');
    expect(openBtn).toBeTruthy();
    expect(playBtn).toBeTruthy();
    expect(dialog).toBeTruthy();
    if (!openBtn || !playBtn || !dialog) return;

    const actions: EchoStonesActionDetail[] = [];
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<EchoStonesActionDetail>).detail);
    };
    document.addEventListener(ECHO_STONES_ACTION_EVENT, onAction);
    try {
      openBtn.click();
      expect(dialog.open).toBe(true);
      expect(dialog.getAttribute('aria-modal')).toBe('true');

      dialog.close();
      await vi.waitFor(
        () => {
          expect(dialog.hasAttribute('aria-modal')).toBe(false);
        },
        { interval: 5 },
      );
      expect(dialog.open).toBe(false);

      otherBtn.focus();
      expect(document.activeElement).toBe(otherBtn);
      dispatchEcho({ active: false, stones: [], nearest: null, totalCount: 0, maxCount: 24 });
      expect(document.activeElement).toBe(otherBtn);

      cleanupHandle?.destroy();
      cleanupHandle?.destroy();
      cleanupHandle = null;

      openBtn.click();
      playBtn.click();
      expect(dialog.open).toBe(false);
      expect(actions).toHaveLength(0);
    } finally {
      document.removeEventListener(ECHO_STONES_ACTION_EVENT, onAction);
    }
  });
});
