import type { ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverPanels, mountUi } from '../../mount.ts';
import type { UiApi, UiState } from '../../types.ts';
import {
  MAX_VISIBLE_CAIRN_MARKERS,
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
  SIGNAL_CAIRNS_READY_EVENT,
  type SignalCairnsActionDetail,
  type SignalCairnsPanelDetail,
  type UiCairnItem,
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

const CIRC_M = 65_536 * 2; // 2048 tiles of 64 m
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
      flags: ['signal-cairns'],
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
});

function mountTestUi(
  viewPose?: Partial<ViewState>,
  opts?: { omitReadViewSnapshot?: boolean },
): {
  root: HTMLElement;
  copied: string[];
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

  const copied: string[] = [];
  const exitLockCount = { count: 0 };
  const releaseInputCount = { count: 0 };

  const api: UiApi = {
    presets: [{ id: 'ringlet', name: 'Ringlet' }],
    initial: makeState(),
    dev: false,
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
    copyText(text) {
      copied.push(text);
      return Promise.resolve();
    },
    exitPointerLock() {
      exitLockCount.count++;
    },
    releaseGameInput() {
      releaseInputCount.count++;
    },
    ...(opts?.omitReadViewSnapshot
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

  const cairnsPanel = discoverPanels().find((p) => p.id === 'cairns');
  expect(cairnsPanel).toBeDefined();
  cleanupHandle = mountUi(root, api, { panels: cairnsPanel ? [cairnsPanel] : [] });
  return { root, copied, exitLockCount, releaseInputCount };
}

function dispatchCairns(detail: SignalCairnsPanelDetail): void {
  document.dispatchEvent(new CustomEvent(SIGNAL_CAIRNS_EVENT, { detail }));
}

function makeCairnItem(id: string, overrides: Partial<UiCairnItem> = {}): UiCairnItem {
  return {
    id,
    kind: 'trail',
    pos: { ts0: 1, s: 20, u: 0, h: 2 },
    phrase: {
      direction: 'spinward',
      subject: 'water',
      distance: '200m',
      glyph: 'wave',
    },
    label: 'Spinward · Water · 200 m · [Wave]',
    patina: 0.1,
    distanceM: 74,
    permalink: 'https://arcward.app/r/amber-reach/a0/0,0?cairn=trail.12ab',
    author: 'local',
    ...overrides,
  };
}

describe('ui/panels/cairns (Chromium)', () => {
  it('stays completely dormant with zero mounted DOM until activated via SIGNAL_CAIRNS_EVENT', () => {
    const { root } = mountTestUi();
    const panelEl = root.querySelector<HTMLElement>('.aw-p-cairns');
    expect(panelEl).not.toBeNull();
    expect(panelEl?.hidden).toBe(true);
    expect(panelEl?.childElementCount).toBe(0);
    expect(root.querySelector('.aw-cairn-dialog')).toBeNull();
  });

  it('projects cairns across the s = 0 seam, caps at 12 markers, and opens inspector actions', () => {
    // Viewer sits near the end of the ring looking spinward (+s) across the s = 0 seam!
    const lastTile = CIRC_M / 64 - 1;
    const { root, copied } = mountTestUi({ ts0: lastTile, s: 54, u: 0, h: 2, yaw: 0, pitch: 0 });
    const actions: SignalCairnsActionDetail[] = [];
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<SignalCairnsActionDetail>).detail);
    };
    document.addEventListener(SIGNAL_CAIRNS_ACTION_EVENT, onAction);

    try {
      // Supply 15 cairns; panel must cap projected markers to MAX_VISIBLE_CAIRN_MARKERS (12).
      const items: UiCairnItem[] = [
        makeCairnItem('seam-cairn', {
          kind: 'beacon',
          pos: { ts0: 0, s: 40, u: 0, h: 2 }, // 50 m spinward across s = 0!
          patina: 0.85,
        }),
      ];
      for (let i = 1; i < 15; i++) {
        items.push(
          makeCairnItem(`cairn-${i}`, {
            pos: { ts0: 0, s: 50 + i * 20, u: i * 5, h: 2 },
          }),
        );
      }

      dispatchCairns({
        active: true,
        cairns: items,
        counts: { trail: 14, maxTrail: 64, beacon: 1, maxBeacon: 16 },
        arrivalPreview: { kind: 'beacon', label: 'Spinward · Water · 200 m · [Wave]' },
      });

      const visibleMarkers = Array.from(
        root.querySelectorAll<HTMLButtonElement>('.aw-cairn-marker'),
      ).filter((b) => !b.hidden);
      expect(visibleMarkers.length).toBe(MAX_VISIBLE_CAIRN_MARKERS);

      const seamBtn = root.querySelector<HTMLButtonElement>(
        '.aw-cairn-marker[data-cairn-id="seam-cairn"]',
      );
      expect(seamBtn).not.toBeNull();
      expect(seamBtn?.dataset.offscreen).toBe('false');
      expect(seamBtn?.dataset.kind).toBe('beacon');
      expect(Number(seamBtn?.style.opacity)).toBeCloseTo(0.76, 2);

      // Arrival preview banner shows validated Tier 1 label
      const arrival = root.querySelector<HTMLElement>('.aw-cairn-arrival');
      expect(arrival?.hidden).toBe(false);
      expect(arrival?.textContent).toContain(
        'Shared Signal Beacon: Spinward · Water · 200 m · [Wave]',
      );

      // Click marker -> inspector opens -> Track, Copy Permalink, Remove
      seamBtn?.click();
      const inspector = root.querySelector<HTMLElement>('.aw-cairn-inspector');
      expect(inspector?.hidden).toBe(false);
      expect(inspector?.textContent).toContain('Weathered');

      inspector?.querySelector<HTMLButtonElement>('button[data-action="track"]')?.click();
      inspector?.querySelector<HTMLButtonElement>('button[data-action="copy"]')?.click();
      inspector?.querySelector<HTMLButtonElement>('button[data-action="remove"]')?.click();

      expect(actions.map((a) => a.type)).toEqual(['track', 'copyPermalink', 'remove']);
      expect(copied).toEqual(['https://arcward.app/r/amber-reach/a0/0,0?cairn=trail.12ab']);
      expect(inspector?.hidden).toBe(true);
    } finally {
      document.removeEventListener(SIGNAL_CAIRNS_ACTION_EVENT, onAction);
    }
  });

  it('opens keyboard-accessible <dialog> composer with WCAG 2.2 AA contrast, zero free-text inputs, and Escape restore', () => {
    const { root, exitLockCount, releaseInputCount } = mountTestUi();
    const actions: SignalCairnsActionDetail[] = [];
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<SignalCairnsActionDetail>).detail);
    };
    document.addEventListener(SIGNAL_CAIRNS_ACTION_EVENT, onAction);

    try {
      dispatchCairns({
        active: true,
        cairns: [],
        counts: { trail: 2, maxTrail: 64, beacon: 1, maxBeacon: 16 },
      });

      const openBtn = root.querySelector<HTMLButtonElement>('.aw-cairn-open-btn');
      expect(openBtn).not.toBeNull();
      openBtn?.focus();
      openBtn?.click();

      const dialog = root.querySelector<HTMLDialogElement>('.aw-cairn-dialog');
      expect(dialog).not.toBeNull();
      if (!dialog) return;
      expect(dialog.open).toBe(true);
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      expect(exitLockCount.count).toBe(1);
      expect(releaseInputCount.count).toBe(1);

      // Zero free-text inputs anywhere in the composer dialog (MP2 Tier 1 guarantee)
      expect(dialog.querySelectorAll('input[type="text"], textarea').length).toBe(0);

      // Verify WCAG 2.2 AA contrast (>= 4.5:1) on dialog text & select controls over worst-case white backdrop
      const dialogStyle = getComputedStyle(dialog);
      const titleEl = dialog.querySelector<HTMLElement>('.aw-cairn-dialog-title');
      const previewEl = dialog.querySelector<HTMLElement>('.aw-cairn-preview');
      expect(titleEl).not.toBeNull();
      expect(previewEl).not.toBeNull();
      if (!titleEl || !previewEl) return;
      const titleRatio = contrastRatio(
        getComputedStyle(titleEl).color,
        dialogStyle.backgroundColor,
      );
      const previewRatio = contrastRatio(
        getComputedStyle(previewEl).color,
        getComputedStyle(previewEl).backgroundColor,
      );
      expect(titleRatio).toBeGreaterThanOrEqual(4.5);
      expect(previewRatio).toBeGreaterThanOrEqual(4.5);

      // Pick Beacon + change phrase wheel selects + submit
      const kindBtns = dialog.querySelectorAll<HTMLButtonElement>('.aw-cairn-kind-btn');
      kindBtns[1]?.click();
      const selects = dialog.querySelectorAll<HTMLSelectElement>('select');
      expect(selects.length).toBe(4);
      const [s0, s1, s2, s3] = [selects[0], selects[1], selects[2], selects[3]];
      if (s0 && s1 && s2 && s3) {
        s0.value = 'spinward';
        s0.dispatchEvent(new Event('change'));
        s1.value = 'cascade';
        s1.dispatchEvent(new Event('change'));
        s2.value = '1km';
        s2.dispatchEvent(new Event('change'));
        s3.value = 'arch';
        s3.dispatchEvent(new Event('change'));
      }
      expect(previewEl.textContent).toBe('Signal Beacon: Spinward · Cascade · 1 km · [Arch]');

      dialog.querySelector<HTMLButtonElement>('.aw-cairn-submit')?.click();
      expect(actions).toEqual([
        {
          type: 'place',
          kind: 'beacon',
          phrase: {
            direction: 'spinward',
            subject: 'cascade',
            distance: '1km',
            glyph: 'arch',
          },
        },
      ]);

      // Cancel event (Escape) closes modal and restores focus to opener
      dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
      expect(dialog.open).toBe(false);
      expect(dialog.hasAttribute('aria-modal')).toBe(false);
      expect(document.activeElement).toBe(openBtn);
    } finally {
      document.removeEventListener(SIGNAL_CAIRNS_ACTION_EVENT, onAction);
    }
  });

  it('meets < 0.2 ms panel update cost budget (10x CI guard per AGENTS.md rule 9)', async () => {
    mountTestUi();
    const items = Array.from({ length: MAX_VISIBLE_CAIRN_MARKERS }, (_, i) =>
      makeCairnItem(`bench-${i}`, { pos: { ts0: 1, s: 10 + i * 20, u: i * 10, h: 2 } }),
    );
    // Warm up DOM
    dispatchCairns({
      active: true,
      cairns: items,
      counts: { trail: 12, maxTrail: 64, beacon: 0, maxBeacon: 16 },
    });

    const N = 200;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          dispatchCairns({
            active: true,
            cairns: items,
            counts: { trail: 12, maxTrail: 64, beacon: 0, maxBeacon: 16 },
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 25 },
    );
    const rawMs = m.ms / N;
    const normMs = m.normalisedMs / N;
    console.log(
      `[sim-signal-cairns-ui] panelUpdate: raw=${rawMs.toFixed(4)} ms, norm=${normMs.toFixed(4)} ms (runner ${m.runnerFactor.toFixed(2)}x, budget 0.200 ms)`,
    );
    // Real budget: < 0.2 ms; CI guard at 10x = 2.0 ms per AGENTS.md rule 9.
    expect(normMs).toBeLessThan(2.0);
  });

  it('dispatches SIGNAL_CAIRNS_READY_EVENT on mount and applies an immediate replay event (#959)', () => {
    let readyCount = 0;
    const onReady = () => {
      readyCount++;
      dispatchCairns({
        active: true,
        cairns: [],
        counts: { trail: 1, maxTrail: 64, beacon: 0, maxBeacon: 16 },
        arrivalPreview: { kind: 'trail', label: 'Here · Overlook · Nearby · [Compass]' },
      });
    };
    document.addEventListener(SIGNAL_CAIRNS_READY_EVENT, onReady);
    try {
      const { root } = mountTestUi();
      expect(readyCount).toBe(1);
      const section = root.querySelector<HTMLElement>('[data-panel="cairns"]');
      expect(section?.hidden).toBe(false);
      expect(root.querySelector<HTMLButtonElement>('.aw-cairn-open-btn')?.textContent).toContain(
        'Place Cairn',
      );
      expect(root.querySelector<HTMLElement>('.aw-cairn-arrival')?.textContent).toContain(
        'Here · Overlook · Nearby · [Compass]',
      );
    } finally {
      document.removeEventListener(SIGNAL_CAIRNS_READY_EVENT, onReady);
    }
  });

  it('mounts .aw-cairn-markers-layer directly on .aw-ui outside .aw-panel backdrop-filter, honors .aw-clean, and cleans up on destroy (#988)', () => {
    const { root } = mountTestUi({ ts0: 0, s: 10, u: 0, h: 2, yaw: 0, pitch: 0 });
    dispatchCairns({
      active: true,
      cairns: [makeCairnItem('layer-cairn', { pos: { ts0: 1, s: 20, u: 0, h: 2 } })],
      counts: { trail: 1, maxTrail: 64, beacon: 0, maxBeacon: 16 },
    });

    const uiHost = root.querySelector<HTMLElement>('.aw-ui');
    const panelEl = root.querySelector<HTMLElement>('.aw-p-cairns');
    const layer = root.querySelector<HTMLElement>('.aw-cairn-markers-layer');
    expect(uiHost).not.toBeNull();
    expect(panelEl).not.toBeNull();
    expect(layer).not.toBeNull();
    if (!uiHost || !panelEl || !layer) return;

    // Layer must sit directly on `.aw-ui`, NOT inside `.aw-panel` whose `backdrop-filter`
    // would shrink the `position: fixed; inset: 0` containing block to the corner button.
    expect(layer.parentElement).toBe(uiHost);
    expect(layer.closest('.aw-panel')).toBeNull();

    const layerRect = layer.getBoundingClientRect();
    const panelRect = panelEl.getBoundingClientRect();
    expect(layerRect.left).toBeLessThanOrEqual(1);
    expect(layerRect.top).toBeLessThanOrEqual(1);
    expect(layerRect.width).toBeGreaterThanOrEqual(window.innerWidth - 1);
    expect(layerRect.height).toBeGreaterThanOrEqual(window.innerHeight - 1);
    expect(layerRect.height).toBeGreaterThan(panelRect.height * 2);
    expect(panelRect.top).toBeGreaterThan(layerRect.top + 10);

    // Clean view (.aw-ui.aw-clean) hides the marker layer cleanly.
    uiHost.classList.add('aw-clean');
    expect(getComputedStyle(layer).display).toBe('none');
    uiHost.classList.remove('aw-clean');
    expect(getComputedStyle(layer).display).not.toBe('none');

    // Deactivation hides the layer; re-activation shows it again.
    dispatchCairns({ active: false, readView: null });
    expect(layer.hidden).toBe(true);
    dispatchCairns({
      active: true,
      cairns: [makeCairnItem('layer-cairn', { pos: { ts0: 1, s: 20, u: 0, h: 2 } })],
    });
    expect(layer.hidden).toBe(false);

    // Panel destroy() removes the detached marker layer from `.aw-ui`.
    cleanupHandle?.destroy();
    cleanupHandle = null;
    expect(layer.isConnected).toBe(false);
    expect(root.querySelector('.aw-cairn-markers-layer')).toBeNull();
  });

  it('projects markers standalone via SignalCairnsPanelDetail.readView when api.readViewSnapshot is omitted (#988)', async () => {
    const { root } = mountTestUi(undefined, { omitReadViewSnapshot: true });
    let yaw = 0;
    let reads = 0;
    const standaloneReadView = (out: ViewState): boolean => {
      reads++;
      out.ts0 = 0;
      out.s = 10;
      out.u = 0;
      out.h = 2;
      out.yaw = yaw;
      out.pitch = 0;
      out.fovRad = 1.2;
      out.tick = 10;
      out.timeS = 10;
      out.mode = 0;
      return true;
    };

    dispatchCairns({
      active: true,
      cairns: [makeCairnItem('solo-cairn', { pos: { ts0: 1, s: 20, u: 0, h: 2 } })],
      counts: { trail: 1, maxTrail: 64, beacon: 0, maxBeacon: 16 },
      readView: standaloneReadView,
    });

    const btn = root.querySelector<HTMLButtonElement>(
      '.aw-cairn-marker[data-cairn-id="solo-cairn"]',
    );
    expect(btn).not.toBeNull();
    expect(btn?.hidden).toBe(false);
    expect(btn?.dataset.offscreen).toBe('false');
    const initialX = Number(btn?.dataset.x);
    expect(initialX).toBeGreaterThan(window.innerWidth * 0.35);
    expect(initialX).toBeLessThan(window.innerWidth * 0.65);

    // Rotate yaw and wait for rAF loop to re-project via detail.readView.
    yaw = 0.25;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const rotatedX = Number(btn?.dataset.x);
    expect(Math.abs(rotatedX - initialX)).toBeGreaterThan(20);

    // Deactivation clears readView and stops the rAF loop.
    dispatchCairns({ active: false, readView: null });
    const readsAfterStop = reads;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    expect(reads).toBe(readsAfterStop);
    expect(btn?.hidden).toBe(true);
  });

  it('preserves opaque WCAG pill styling on .aw-cairn-marker and hides pooled [hidden] markers over .aw-ui button (#1254)', () => {
    const { root } = mountTestUi({ ts0: 0, s: 10, u: 0, h: 2, yaw: 0, pitch: 0 });
    dispatchCairns({
      active: true,
      cairns: [makeCairnItem('wcag-cairn', { pos: { ts0: 1, s: 20, u: 0, h: 2 } })],
      counts: { trail: 1, maxTrail: 64, beacon: 0, maxBeacon: 16 },
    });

    const markers = [...root.querySelectorAll<HTMLButtonElement>('.aw-cairn-marker')];
    expect(markers.length).toBe(MAX_VISIBLE_CAIRN_MARKERS);

    const visible = markers.find((m) => !m.hidden);
    expect(visible).toBeDefined();
    if (!visible) return;
    const visStyle = getComputedStyle(visible);
    expect(parseRgba(visStyle.backgroundColor)[3]).toBeGreaterThanOrEqual(0.9);
    expect(contrastRatio(visStyle.color, visStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    expect(visStyle.borderRadius).toBe('999px');

    const hiddenMarkers = markers.filter((m) => m.hidden);
    expect(hiddenMarkers.length).toBe(MAX_VISIBLE_CAIRN_MARKERS - 1);
    for (const hm of hiddenMarkers) {
      expect(getComputedStyle(hm).display).toBe('none');
    }

    // Regression (#1407): composer kind/cancel buttons beat base `.aw-ui button` specificity.
    root.querySelector<HTMLButtonElement>('.aw-cairn-open-btn')?.click();
    const kindBtn = root.querySelector<HTMLButtonElement>('.aw-cairn-kind-btn');
    const cancelBtn = root.querySelector<HTMLButtonElement>('.aw-cairn-cancel');
    expect(kindBtn).not.toBeNull();
    expect(cancelBtn).not.toBeNull();
    expect(getComputedStyle(kindBtn as HTMLElement).minHeight).toBe('44px');
    expect(getComputedStyle(cancelBtn as HTMLElement).minHeight).toBe('36px');
  });
});
