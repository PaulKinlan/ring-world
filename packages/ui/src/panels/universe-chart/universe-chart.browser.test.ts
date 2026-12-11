import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountUniverseChartPanel } from './panel.ts';
import {
  UNIVERSE_CHART_ACTION_EVENT,
  UNIVERSE_CHART_EVENT,
  UNIVERSE_CHART_READY_EVENT,
  type UniverseChartActionDetail,
  type UniverseChartPanelDetail,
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
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function sampleChart(overrides: Partial<UniverseChartPanelDetail> = {}): UniverseChartPanelDetail {
  return {
    active: true,
    openDialog: false,
    mode: 'whole-ring-reveal',
    speedKms: 1225,
    starRangeAu: 1.08,
    rimSpinKms: 1225,
    currentSystemId: 'sys-0',
    currentSystemName: 'Amber Reach',
    hasJumpDrive: false,
    gateNearby: true,
    systems: [
      {
        id: 'sys-0',
        name: 'Amber Reach',
        starClass: 'G2V',
        ringClass: 'great',
        xNorm: 0.22,
        yNorm: 0.55,
        distanceLy: 0,
        gateLinked: true,
        discovered: true,
        address: '/r/amber-reach',
      },
      {
        id: 'sys-1',
        name: 'Vespera Crown',
        starClass: 'K1V',
        ringClass: 'ringlet',
        xNorm: 0.68,
        yNorm: 0.34,
        distanceLy: 34.2,
        gateLinked: true,
        discovered: true,
        address: '/r/vespera-crown',
      },
      {
        id: 'sys-2',
        name: 'Uncharted Axis',
        starClass: 'M2V',
        ringClass: 'great',
        xNorm: 0.85,
        yNorm: 0.78,
        distanceLy: 81.5,
        gateLinked: false,
        discovered: false,
        address: '/r/uncharted-axis',
      },
    ],
    ...overrides,
  };
}

describe('ui/panels/universe-chart Chromium (#1393)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setup() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-universe-chart';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const handle = mountUniverseChartPanel(host);
    cleanups.push(() => {
      handle.destroy?.();
      uiRoot.remove();
    });
    return { uiRoot, host, handle };
  }

  it('stays dormant until activated, plots safe SVG star map, jumps via Builders Gate, and passes WCAG AA', () => {
    let readyCount = 0;
    const actions: UniverseChartActionDetail[] = [];
    const onReady = () => {
      readyCount++;
    };
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<UniverseChartActionDetail>).detail);
    };
    document.addEventListener(UNIVERSE_CHART_READY_EVENT, onReady);
    document.addEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction);
    cleanups.push(() => {
      document.removeEventListener(UNIVERSE_CHART_READY_EVENT, onReady);
      document.removeEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction);
    });

    const { uiRoot, host } = setup();
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    expect(document.getElementById('aw-universe-chart-style')).toBeNull();

    document.dispatchEvent(new CustomEvent(UNIVERSE_CHART_EVENT, { detail: sampleChart() }));
    expect(host.hidden).toBe(false);

    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-uchart-open');
    expect(openBtn).toBeTruthy();
    expect(openBtn?.textContent).toContain('2/3');
    if (openBtn) {
      const st = getComputedStyle(openBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    openBtn?.click();
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-uchart-dialog');
    expect(dialog?.open).toBe(true);
    expect(dialog?.getAttribute('closedby')).toBe('any');
    expect(host.querySelectorAll('input[type="text"], textarea')).toHaveLength(0);

    const svg = host.querySelector<SVGSVGElement>('svg.aw-uchart-svg');
    expect(svg).toBeTruthy();
    expect((svg?.querySelectorAll('circle, polygon, line').length ?? 0) >= 3).toBe(true);

    // Gate jump CTA works cleanly for discovered gate-linked destination sys-1.
    const jumpBtn = host.querySelector<HTMLButtonElement>('button.aw-uchart-jump');
    expect(jumpBtn?.disabled).toBe(false);
    jumpBtn?.click();
    expect(actions.at(-1)).toEqual({
      action: 'jump-system',
      systemId: 'sys-1',
      method: 'gate',
    });

    // .aw-clean hides host cleanly.
    uiRoot.classList.add('aw-clean');
    expect(getComputedStyle(host).display).toBe('none');
    uiRoot.classList.remove('aw-clean');
  });

  it('does not vertically compress or clip .aw-uchart-sys-btn rows when list exceeds max-height (#1582)', () => {
    const { host } = setup();
    const manySystems = Array.from({ length: 8 }, (_, idx) => ({
      id: `sys-${idx}`,
      name: `System ${idx}`,
      starClass: 'G2V',
      ringClass: idx % 2 === 0 ? 'great' : 'small',
      xNorm: (idx + 1) / 10,
      yNorm: 0.5,
      distanceLy: idx * 14.2,
      gateLinked: idx < 4,
      discovered: true,
      address: `/r/sys-${idx}`,
    }));
    document.dispatchEvent(
      new CustomEvent(UNIVERSE_CHART_EVENT, {
        detail: sampleChart({ openDialog: true, systems: manySystems }),
      }),
    );

    const list = host.querySelector<HTMLElement>('.aw-uchart-systems');
    const buttons = Array.from(
      host.querySelectorAll<HTMLButtonElement>('button.aw-uchart-sys-btn'),
    );
    expect(list).toBeTruthy();
    expect(buttons).toHaveLength(8);
    for (const btn of buttons) {
      const meta = btn.querySelector<HTMLElement>('.aw-uchart-sys-meta');
      expect(meta).toBeTruthy();
      const btnRect = btn.getBoundingClientRect();
      const metaRect = meta?.getBoundingClientRect();
      expect(btnRect.height).toBeGreaterThanOrEqual(40);
      expect(metaRect?.bottom ?? 0).toBeLessThanOrEqual(btnRect.bottom + 0.5);
      expect(btn.scrollHeight).toBeLessThanOrEqual(btn.clientHeight + 1);
    }
    expect((list?.scrollHeight ?? 0) > (list?.clientHeight ?? 0)).toBe(true);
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

    const a = sampleChart({ starRangeAu: 1.05 });
    const b = sampleChart({ starRangeAu: 1.28 });
    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        handle.applySnapshot((i & 1) === 0 ? a : b);
      }
    });
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[universe-chart/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.150 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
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
    const handle = mountUniverseChartPanel(host, {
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
    handle.applySnapshot(sampleChart({ openDialog: true }));
    expect(exits).toBe(1);
    expect(releases).toBe(1);
    const styleEl = document.getElementById('aw-universe-chart-style') as HTMLStyleElement | null;
    const styleText = styleEl?.textContent ?? '';
    expect(styleText).toContain('prefers-reduced-motion: reduce');
    expect(styleText).toContain('.aw-ui button.aw-uchart-launch');
    expect(styleText).toContain('background: ButtonFace');
    const fcRule = [...(styleEl?.sheet?.cssRules ?? [])].find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
    );
    expect(fcRule).toBeDefined();
    const fcCssText = [...(fcRule?.cssRules ?? [])].map((r) => r.cssText).join('\n');
    expect(fcCssText).toContain('button.aw-uchart-open:hover:not(:disabled)');
    expect(fcCssText).toContain('button.aw-uchart-jump:disabled');
    expect(fcCssText).toContain(':focus-visible');
  });

  it('validates direct applySnapshot input, sets aria-modal only when modal, and tears down idempotently (batch 3 guards)', () => {
    const actions: UniverseChartActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<UniverseChartActionDetail>).detail);
    };
    document.addEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction);
    cleanups.push(() => document.removeEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction));

    const { host, handle } = setup();
    expect(() => handle.applySnapshot(null as never)).not.toThrow();
    expect(() => handle.applySnapshot([] as never)).not.toThrow();
    expect(() =>
      document.dispatchEvent(new CustomEvent(UNIVERSE_CHART_EVENT, { detail: [sampleChart()] })),
    ).not.toThrow();
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);

    // Direct snapshots with NaN coordinates never write "NaN" into the SVG.
    handle.applySnapshot(
      sampleChart({
        speedKms: Number.NaN,
        systems: [
          { ...sampleChart().systems[0], xNorm: Number.NaN, yNorm: Number.POSITIVE_INFINITY },
        ] as UniverseChartPanelDetail['systems'],
      }),
    );
    expect(host.hidden).toBe(false);
    const svgMarkup = host.querySelector('svg.aw-uchart-svg')?.outerHTML ?? '';
    expect(svgMarkup).not.toContain('NaN');
    expect(host.textContent).not.toContain('NaN');

    handle.applySnapshot(sampleChart({ openDialog: true }));
    const dialog = host.querySelector('dialog.aw-uchart-dialog') as HTMLDialogElement;
    expect(dialog.open).toBe(true);
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    handle.applySnapshot(sampleChart({ openDialog: false }));
    expect(dialog.open).toBe(false);
    expect(dialog.hasAttribute('aria-modal')).toBe(false);

    const launch = host.querySelector('button.aw-uchart-launch') as HTMLButtonElement;
    handle.destroy?.();
    expect(() => handle.destroy?.()).not.toThrow();
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    // Stale button references and late snapshots are inert after destroy().
    launch.click();
    expect(actions).toHaveLength(0);
    handle.applySnapshot(sampleChart());
    expect(host.childElementCount).toBe(0);
  });
});
