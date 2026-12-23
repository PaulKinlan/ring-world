import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountTransitRidePanel } from './panel.ts';
import {
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
} from './types.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function sampleDetail(overrides: Partial<TransitRidePanelDetail> = {}): TransitRidePanelDetail {
  return {
    active: true,
    openDialog: false,
    reducedMotion: false,
    currentStationId: 'hub-0',
    currentStationName: 'Datum Hub',
    stations: [
      {
        id: 'hub-0',
        name: 'Datum Hub',
        kind: 'surface-hub',
        lineIds: [0],
        unlocked: true,
        accessibleFromSurface: true,
        distanceKm: 0,
        direction: 'spinward',
        segmentState: 'intact',
        estimatedRideS: 0,
        brokenHops: 0,
      },
      {
        id: 'rim-north-1',
        name: 'North Rim Overlook',
        kind: 'rim-terminal',
        lineIds: [0, 2],
        unlocked: true,
        accessibleFromSurface: true,
        distanceKm: 24500,
        direction: 'antispin',
        segmentState: 'intact',
        estimatedRideS: 16,
        brokenHops: 0,
      },
      {
        id: 'undercroft-2',
        name: 'Foundry Shaft B4',
        kind: 'buried-undercroft',
        lineIds: [1],
        unlocked: false,
        accessibleFromSurface: false,
        distanceKm: 9200,
        direction: 'spinward',
        segmentState: 'broken',
        estimatedRideS: 12,
        brokenHops: 1,
      },
    ],
    routePreview: {
      fromId: 'hub-0',
      toId: 'rim-north-1',
      direction: 'antispin',
      distanceKm: 24500,
      compressedRideS: 16,
      brokenHops: 0,
      rimTerminal: true,
      segmentStates: ['intact', 'degraded', 'intact'],
    },
    ride: null,
    ...overrides,
  };
}

describe('ui/panels/transit-ride Chromium (#1322)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setup() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-transit-ride';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const handle = mountTransitRidePanel(host);
    cleanups.push(() => {
      handle.destroy?.();
      uiRoot.remove();
    });
    return { uiRoot, host, handle };
  }

  it('renders the latest closed snapshot once on open and keeps focus across unchanged polls', () => {
    const { host, handle } = setup();
    handle.applySnapshot(sampleDetail({ stations: [] }));
    const dialog = host.querySelector('dialog');
    const list = host.querySelector('.aw-transit-station-list');
    const stats = host.querySelector('.aw-transit-preview-stats');
    const open = host.querySelector<HTMLButtonElement>('.aw-transit-open');
    if (!dialog || !list || !stats || !open) throw new Error('missing transit selector');
    const observer = new MutationObserver(() => {});
    observer.observe(dialog, { childList: true, subtree: true });
    cleanups.push(() => observer.disconnect());
    for (let i = 0; i < 20; i++) {
      document.dispatchEvent(new CustomEvent(TRANSIT_RIDE_EVENT, { detail: sampleDetail() }));
    }
    expect(observer.takeRecords()).toHaveLength(0);
    expect(open.textContent).toContain('2/3');
    open.click();
    const changes = observer.takeRecords();
    expect(changes.filter((m) => m.target === stats)).toHaveLength(1);
    expect(list.childElementCount).toBe(3);
    const button = list.querySelector('button');
    if (!button) throw new Error('missing station button');
    button.focus();
    for (let i = 0; i < 20; i++) handle.applySnapshot(sampleDetail({ openDialog: true }));
    expect(observer.takeRecords()).toHaveLength(0);
    expect(document.activeElement).toBe(button);
    handle.applySnapshot(sampleDetail({ openDialog: true, routePreview: null }));
    expect(observer.takeRecords().some((m) => m.target instanceof SVGElement)).toBe(true);
    expect(document.activeElement).toBe(button);
    handle.applySnapshot(sampleDetail({ stations: [] }));
    expect(observer.takeRecords()).toHaveLength(0);
    open.click();
    expect(list.childElementCount).toBe(0);
  });

  it('stays dormant with zero DOM until activated, dispatches READY/actions, enforces WCAG AA & 0.00 g rim indicator', async () => {
    let readyCount = 0;
    const actions: TransitRideActionDetail[] = [];
    const onReady = () => {
      readyCount++;
    };
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<TransitRideActionDetail>).detail);
    };
    document.addEventListener(TRANSIT_RIDE_READY_EVENT, onReady);
    document.addEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
    cleanups.push(() => {
      document.removeEventListener(TRANSIT_RIDE_READY_EVENT, onReady);
      document.removeEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
    });

    const { uiRoot, host } = setup();
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    expect(document.getElementById('aw-transit-ride-style')).toBeNull();

    document.dispatchEvent(new CustomEvent(TRANSIT_RIDE_EVENT, { detail: sampleDetail() }));
    expect(host.hidden).toBe(false);

    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-transit-open');
    expect(openBtn).toBeTruthy();
    expect(openBtn?.textContent).toContain('2/3');

    // Specificity check: `.aw-ui button.aw-transit-open` beats generic `.aw-ui button` fallback.
    const openStyle = openBtn ? getComputedStyle(openBtn) : null;
    expect(openStyle).toBeTruthy();
    if (openStyle) {
      expect(contrastRatio(openStyle.color, openStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // Open station selector dialog, filter Unlocked, board route.
    openBtn?.click();
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-transit-dialog');
    expect(dialog?.open).toBe(true);
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(host.querySelectorAll('input[type="text"], textarea')).toHaveLength(0);

    const unlockedTab = host.querySelector<HTMLButtonElement>(
      'button.aw-transit-tab[data-filter="unlocked"]',
    );
    unlockedTab?.click();
    expect(host.querySelectorAll('.aw-transit-station-row')).toHaveLength(2);

    const boardBtn = host.querySelector<HTMLButtonElement>('button.aw-transit-board');
    expect(boardBtn?.disabled).toBe(false);
    boardBtn?.click();
    expect(actions.some((a) => a.action === 'board-route' && a.toId === 'rim-north-1')).toBe(true);

    // SVG schematic uses zero innerHTML and explicit SVG primitives.
    const svg = host.querySelector<SVGSVGElement>('svg.aw-transit-svg');
    expect(svg).toBeTruthy();
    expect((svg?.querySelectorAll('path, circle, line').length ?? 0) >= 3).toBe(true);

    // Trigger active compressed rim ride with anti-spinward weightlessness & high flicker Hz input.
    document.dispatchEvent(
      new CustomEvent(TRANSIT_RIDE_EVENT, {
        detail: sampleDetail({
          openDialog: false,
          ride: {
            phase: 'rim-cruise',
            fromName: 'Datum Hub',
            toName: 'North Rim Overlook',
            direction: 'antispin',
            progress: 0.55,
            remainingS: 7.2,
            totalDurationS: 16,
            speedKms: 1531,
            effectiveG: 0.0,
            rimWeightless: true,
            shadowBandCount: 6,
            shadowFlickerPhase: 0.4,
            shadowFlickerHz: 8.5,
          },
        }),
      }),
    );

    const rideCard = host.querySelector<HTMLElement>('.aw-transit-ride-card');
    expect(rideCard?.hidden).toBe(false);
    expect(rideCard?.textContent).toContain('Weightless');
    expect(rideCard?.textContent).toContain('2.5 Hz');

    // Reduced-motion switches flicker indicator cleanly to Smooth Fade.
    document.dispatchEvent(
      new CustomEvent(TRANSIT_RIDE_EVENT, {
        detail: sampleDetail({
          reducedMotion: true,
          ride: {
            phase: 'tube-cruise',
            fromName: 'Datum Hub',
            toName: 'North Rim Overlook',
            direction: 'spinward',
            progress: 0.4,
            remainingS: 9.6,
            totalDurationS: 16,
            speedKms: 980,
            effectiveG: 0.99,
            rimWeightless: false,
            shadowBandCount: 4,
            shadowFlickerPhase: 0.2,
            shadowFlickerHz: 2.2,
          },
        }),
      }),
    );
    expect(rideCard?.textContent).toContain('Reduced Fade');

    // Clean view suppresses visibility cleanly.
    uiRoot.classList.add('aw-clean');
    expect(getComputedStyle(host).display).toBe('none');
    uiRoot.classList.remove('aw-clean');
  });

  it('meets < 0.01 ms dormant and < 0.15 ms active update budgets via measureBudget', async () => {
    const { host, handle } = setup();
    const N = 300;
    const dormant = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        handle.render?.(new Set());
        if (!host.hidden) throw new Error('expected dormant hidden');
      }
    });
    const dormantPerCallMs = dormant.normalisedMs / N;

    const detailA = sampleDetail({
      ride: {
        phase: 'rim-cruise',
        fromName: 'Datum Hub',
        toName: 'North Rim Overlook',
        direction: 'antispin',
        progress: 0.25,
        remainingS: 12,
        totalDurationS: 16,
        speedKms: 1500,
        effectiveG: 0.0,
        rimWeightless: true,
        shadowBandCount: 6,
        shadowFlickerPhase: 0.3,
        shadowFlickerHz: 2.0,
      },
    });
    const detailB = sampleDetail({
      ride: {
        phase: 'rim-cruise',
        fromName: 'Datum Hub',
        toName: 'North Rim Overlook',
        direction: 'antispin',
        progress: 0.65,
        remainingS: 5.6,
        totalDurationS: 16,
        speedKms: 1500,
        effectiveG: 0.01,
        rimWeightless: true,
        shadowBandCount: 6,
        shadowFlickerPhase: 0.7,
        shadowFlickerHz: 2.0,
      },
    });
    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        handle.applySnapshot((i & 1) === 0 ? detailA : detailB);
      }
    });
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[transit-ride/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.150 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    // Real budgets: dormant < 0.01 ms, active < 0.15 ms (10x CI guard per AGENTS.md rule 9).
    expect(dormantPerCallMs).toBeLessThan(0.1);
    expect(activePerCallMs).toBeLessThan(1.5);
  });

  it('releases pointer lock and held input on dialog open and includes forced-colors button rules (#1467)', () => {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    let exits = 0;
    let releases = 0;
    const handle = mountTransitRidePanel(host, {
      exitPointerLock: () => {
        exits++;
      },
      releaseGameInput: () => {
        releases++;
      },
    });
    cleanups.push(() => {
      handle.destroy?.();
      uiRoot.remove();
    });
    handle.applySnapshot(sampleDetail({ openDialog: true }));
    expect(exits).toBe(1);
    expect(releases).toBe(1);
    const styleEl = document.getElementById('aw-transit-ride-style') as HTMLStyleElement | null;
    const styleText = styleEl?.textContent ?? '';
    expect(styleText).toContain('.aw-ui button.aw-transit-abort');
    expect(styleText).toContain('.aw-ui button.aw-transit-repair');
    expect(styleText).toContain('background: ButtonFace');
    const fcRule = [...(styleEl?.sheet?.cssRules ?? [])].find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
    );
    expect(fcRule).toBeDefined();
    const fcCssText = [...(fcRule?.cssRules ?? [])].map((r) => r.cssText).join('\n');
    expect(fcCssText).toContain('button.aw-transit-open:hover:not(:disabled)');
    expect(fcCssText).toContain('button.aw-transit-board:disabled');
    expect(fcCssText).toContain(':focus-visible');
  });

  it('removes aria-modal on close, avoids focus theft when already closed, emits close-selector once on destroy(), and ignores stale clicks', () => {
    const actions: TransitRideActionDetail[] = [];
    const onAction = (e: Event) => {
      actions.push((e as CustomEvent<TransitRideActionDetail>).detail);
    };
    document.addEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction);
    cleanups.push(() => document.removeEventListener(TRANSIT_RIDE_ACTION_EVENT, onAction));

    const { uiRoot, host, handle } = setup();
    const otherBtn = document.createElement('button');
    otherBtn.textContent = 'Canvas Focus';
    uiRoot.appendChild(otherBtn);

    handle.applySnapshot(sampleDetail({ active: true, openDialog: false }));
    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-transit-open');
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-transit-dialog');
    expect(openBtn).toBeTruthy();
    expect(dialog).toBeTruthy();
    if (!openBtn || !dialog) return;

    otherBtn.focus();
    handle.applySnapshot(sampleDetail({ active: false, openDialog: false }));
    expect(document.activeElement).toBe(otherBtn);

    handle.applySnapshot(sampleDetail({ active: true, openDialog: false }));
    openBtn.click();
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('aria-modal')).toBe('true');

    handle.applySnapshot(sampleDetail({ active: true, openDialog: false }));
    expect(dialog.open).toBe(false);
    expect(dialog.hasAttribute('aria-modal')).toBe(false);

    otherBtn.focus();
    handle.applySnapshot(sampleDetail({ active: false, openDialog: false }));
    expect(document.activeElement).toBe(otherBtn);

    handle.applySnapshot(sampleDetail({ active: true, openDialog: true }));
    expect(dialog.open).toBe(true);
    actions.length = 0;

    handle.destroy?.();
    handle.destroy?.();
    expect(actions.filter((a) => a.action === 'close-selector')).toHaveLength(1);

    actions.length = 0;
    openBtn.click();
    expect(actions).toHaveLength(0);
  });
});
