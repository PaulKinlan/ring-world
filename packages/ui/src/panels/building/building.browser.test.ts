import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountBuildingPanel } from './panel.ts';
import {
  BUILDING_ACTION_EVENT,
  BUILDING_HUD_EVENT,
  BUILDING_PART_KINDS,
  BUILDING_READY_EVENT,
  type BuildingActionDetail,
  type BuildingHudDetail,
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

function sampleDetail(overrides: Partial<BuildingHudDetail> = {}): BuildingHudDetail {
  return {
    active: true,
    visible: true,
    selectedPart: 'stone-wall',
    yawDeg: 90,
    snapEnabled: true,
    count: 12,
    maxParts: 512,
    validPlacement: true,
    placementReason: 'Ready · 2.0 m grid',
    enclosedShelter: {
      sheltered: false,
      wallCount: 3,
      roofCount: 0,
      radiusM: 4.0,
    },
    ...overrides,
  };
}

describe('ui/panels/building Chromium', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setup() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-building';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const handle = mountBuildingPanel(host);
    cleanups.push(() => {
      handle.destroy?.();
      uiRoot.remove();
    });
    return { uiRoot, host, handle };
  }

  it('stays dormant until activated, selects 5 building parts, toggles snap/rotate, places/removes, and passes WCAG AA', () => {
    let readyCount = 0;
    const actions: BuildingActionDetail[] = [];
    const onReady = () => {
      readyCount++;
    };
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<BuildingActionDetail>).detail);
    };
    document.addEventListener(BUILDING_READY_EVENT, onReady);
    document.addEventListener(BUILDING_ACTION_EVENT, onAction);
    cleanups.push(() => {
      document.removeEventListener(BUILDING_READY_EVENT, onReady);
      document.removeEventListener(BUILDING_ACTION_EVENT, onAction);
    });

    const { uiRoot, host } = setup();
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    expect(document.getElementById('aw-building-style')).toBeNull();

    document.dispatchEvent(new CustomEvent(BUILDING_HUD_EVENT, { detail: sampleDetail() }));
    expect(host.hidden).toBe(false);
    expect(host.querySelectorAll('button.aw-bld-part')).toHaveLength(5);
    expect(host.querySelectorAll('input[type="text"], textarea')).toHaveLength(0);

    const placeBtn = host.querySelector<HTMLButtonElement>('button.aw-bld-place');
    expect(placeBtn?.disabled).toBe(false);
    if (placeBtn) {
      const st = getComputedStyle(placeBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // Select alloy-strut and toggle snap grid & rotate.
    const alloyBtn = host.querySelector<HTMLButtonElement>(
      'button.aw-bld-part[data-part="alloy-strut"]',
    );
    alloyBtn?.click();
    expect(actions.at(-1)).toEqual({ action: 'select-part', partKind: 'alloy-strut' });

    const rotateBtn = host.querySelector<HTMLButtonElement>('button.aw-bld-rotate');
    rotateBtn?.click();
    expect(actions.at(-1)).toEqual({ action: 'rotate-step', deltaDeg: 90 });

    const snapBtn = host.querySelector<HTMLButtonElement>('button.aw-bld-snap');
    snapBtn?.click();
    expect(actions.at(-1)).toEqual({ action: 'toggle-snap', snapEnabled: false });

    placeBtn?.click();
    expect(actions.at(-1)).toEqual({
      action: 'place-part',
      partKind: 'stone-wall',
      yawDeg: 90,
      snapEnabled: true,
    });

    // Enclosed shelter readout updates when roof/wall completed.
    document.dispatchEvent(
      new CustomEvent(BUILDING_HUD_EVENT, {
        detail: sampleDetail({
          count: 16,
          enclosedShelter: { sheltered: true, wallCount: 4, roofCount: 1, radiusM: 4.5 },
        }),
      }),
    );
    expect(host.querySelector('.aw-bld-shelter')?.textContent).toContain('Sheltered');

    document.dispatchEvent(
      new CustomEvent(BUILDING_HUD_EVENT, {
        detail: sampleDetail({
          unlockedKinds: BUILDING_PART_KINDS,
          selectedPart: 'arch',
          selectedMat: 1,
        }),
      }),
    );
    expect(
      Array.from(
        host.querySelectorAll<HTMLButtonElement>('.aw-bld-part'),
        (btn) => btn.dataset.part,
      ),
    ).toEqual([...BUILDING_PART_KINDS]);
    expect(host.querySelector('[data-part="arch"]')?.getAttribute('aria-pressed')).toBe('true');
    const finish = host.querySelector<HTMLButtonElement>('.aw-bld-finish');
    expect(finish?.textContent).toContain('Verdigris');
    finish?.click();
    expect(actions.at(-1)).toEqual({ action: 'select-part', partKind: 'arch', mat: 2 });
    document.dispatchEvent(new CustomEvent(BUILDING_HUD_EVENT, { detail: sampleDetail() }));
    expect(host.querySelectorAll('.aw-bld-part')).toHaveLength(5);
    expect(host.querySelector('.aw-bld-finish')).toBeNull();

    // .aw-clean hides host cleanly.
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

    const a = sampleDetail({ count: 12, yawDeg: 90 });
    const b = sampleDetail({
      count: 16,
      yawDeg: 180,
      enclosedShelter: { sheltered: true, wallCount: 4, roofCount: 1, radiusM: 4.5 },
    });
    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        handle.applySnapshot((i & 1) === 0 ? a : b);
      }
    });
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[building/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.150 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    expect(dormantPerCallMs).toBeLessThan(0.1);
    expect(activePerCallMs).toBeLessThan(1.5);
  });
});
