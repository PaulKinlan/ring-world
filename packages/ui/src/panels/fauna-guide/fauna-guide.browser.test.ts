import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverPanels, mountUi } from '../../mount.ts';
import { mountFaunaGuidePanel } from './panel.ts';
import {
  FAUNA_GUIDE_ACTION_EVENT,
  FAUNA_GUIDE_EVENT,
  FAUNA_GUIDE_READY_EVENT,
  type FaunaGuideActionDetail,
  type FaunaGuideDetail,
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

const SAMPLE_GUIDE: FaunaGuideDetail = {
  active: true,
  openDialog: false,
  ringLabel: 'Amber Reach',
  strangeness: 0.42,
  sunPhaseLabel: 'Afternoon · Arch High',
  quietObserve: false,
  selectedSpeciesId: 1,
  species: [
    {
      id: 1,
      name: 'Rim Strider',
      lineageLabel: 'Clade I · Steppes',
      bodyPlan: 'grazer',
      diet: 'herbivore',
      activityCycle: 'diurnal',
      behavior: 'graze',
      herdCount: 3,
      creatureCount: 18,
      scattered: false,
      discovered: true,
      cruiseSpeedMps: 4.2,
      habitatHint: 'Steppe Terraces',
    },
    {
      id: 2,
      name: 'Shadow Glidewing',
      lineageLabel: 'Clade IV · Sky Slab',
      bodyPlan: 'glider',
      diet: 'omnivore',
      activityCycle: 'crepuscular',
      behavior: 'flee',
      herdCount: 1,
      creatureCount: 5,
      scattered: true,
      discovered: true,
      cruiseSpeedMps: 11.4,
      habitatHint: 'Terminator Updrafts',
    },
  ],
};

describe('ui/panels/fauna-guide Chromium', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setup() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-fauna-guide';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const handle = mountFaunaGuidePanel(host);
    cleanups.push(() => {
      handle.destroy();
      uiRoot.remove();
    });
    return { uiRoot, host, handle };
  }

  it('stays dormant with zero DOM/style until activated, renders lineage/diet/circadian/scatter alerts, emits actions & meets WCAG AA across 1x-2x scale', () => {
    let readyCount = 0;
    const actions: FaunaGuideActionDetail[] = [];
    const onReady = () => {
      readyCount++;
    };
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<FaunaGuideActionDetail>).detail);
    };
    document.addEventListener(FAUNA_GUIDE_READY_EVENT, onReady);
    document.addEventListener(FAUNA_GUIDE_ACTION_EVENT, onAction);
    cleanups.push(() => {
      document.removeEventListener(FAUNA_GUIDE_READY_EVENT, onReady);
      document.removeEventListener(FAUNA_GUIDE_ACTION_EVENT, onAction);
    });

    const { uiRoot, host } = setup();
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    expect(document.getElementById('aw-fauna-guide-style')).toBeNull();

    document.dispatchEvent(new CustomEvent(FAUNA_GUIDE_EVENT, { detail: SAMPLE_GUIDE }));
    expect(host.hidden).toBe(false);

    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-fguide-open');
    expect(openBtn?.textContent).toBe('Fauna 2/2 · ! 1 scatter');
    if (openBtn) {
      const st = getComputedStyle(openBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    openBtn?.click();
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-fguide-dialog');
    expect(dialog?.open).toBe(true);
    expect(host.querySelectorAll('input, textarea, select')).toHaveLength(0);

    for (const el of [
      ...host.querySelectorAll<HTMLButtonElement>('button.aw-fguide-card'),
      ...host.querySelectorAll<HTMLButtonElement>('button.aw-fguide-action'),
    ]) {
      const st = getComputedStyle(el);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    // Select scattered species 2 -> Track Closest Herd -> Quiet Observe
    host.querySelector<HTMLButtonElement>('button[data-fguide-species="2"]')?.click();
    expect(actions.at(-1)).toEqual({ action: 'select-species', speciesId: 2 });

    host.querySelector<HTMLButtonElement>('button[data-fguide-track]')?.click();
    expect(actions.at(-1)).toEqual({ action: 'track-herd', speciesId: 1 });

    host.querySelector<HTMLButtonElement>('button[data-fguide-quiet]')?.click();
    expect(actions.at(-1)).toEqual({ action: 'quiet-observe', enabled: true });

    // Check 200% --aw-scale keeps dialog inside viewport
    uiRoot.style.setProperty('--aw-scale', '2');
    const rect = dialog?.getBoundingClientRect();
    expect(rect).toBeTruthy();
    if (rect) {
      expect(rect.width).toBeGreaterThan(200);
      expect(rect.right).toBeLessThanOrEqual(window.innerWidth + 1);
      expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
    }

    const styleEl = document.getElementById('aw-fauna-guide-style') as HTMLStyleElement | null;
    const fcRule = [...(styleEl?.sheet?.cssRules ?? [])].find(
      (r): r is CSSMediaRule =>
        r instanceof CSSMediaRule && r.conditionText.includes('forced-colors: active'),
    );
    expect(fcRule).toBeDefined();
    const fcCssText = [...(fcRule?.cssRules ?? [])].map((r) => r.cssText).join('\n');
    expect(fcCssText).toContain('button.aw-fguide-open:hover:not(:disabled)');
    expect(fcCssText).toContain('button.aw-fguide-action:disabled');
    expect(fcCssText).toContain(':focus-visible');

    host.querySelector<HTMLButtonElement>('button[data-fguide-close]')?.click();
    expect(dialog?.open).toBe(false);
  });

  it('meets dormant and active render budgets under mountUi', async () => {
    const overlay = document.createElement('div');
    document.body.appendChild(overlay);
    const ui = mountUi(
      overlay,
      {
        presets: [{ id: 'standard', name: 'Standard' }],
        initial: {
          ring: {
            id: 'standard',
            name: 'Standard',
            seed: '1',
            ringRadiusM: 1_500_000,
            ringWidthM: 2_000,
            floorDepthM: 50,
            gravityMps2: 9.81,
            periodS: 86_400,
            rimWallHeightM: 4_000,
            bandCount: 1,
            bandThicknessM: 20,
            starClass: 'G2',
            starLuminositySun: 1,
            condition: 1,
          } as unknown as Parameters<typeof mountUi>[1]['initial']['ring'],
          address: {
            ring: 'standard',
            overrides: {},
            flags: [],
          } as unknown as Parameters<typeof mountUi>[1]['initial']['address'],
          dayFraction: 0.25,
          timeScale: 1,
          mode: 'walk',
          survey: null,
        },
        setTimeScale: () => {},
        setTimeOfDay: () => {},
        setMode: () => {},
        dev: false,
      },
      { panels: discoverPanels() },
    );
    cleanups.push(() => {
      ui.destroy();
      overlay.remove();
    });

    const panelHost = overlay.querySelector<HTMLElement>('.aw-p-fauna-guide');
    expect(panelHost).toBeTruthy();
    expect(panelHost?.hidden).toBe(true);
    expect(panelHost?.childElementCount).toBe(0);

    const N = 200;
    const dormant = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        document.dispatchEvent(new CustomEvent(FAUNA_GUIDE_EVENT, { detail: { active: false } }));
        if (!panelHost?.hidden) throw new Error('expected dormant hidden');
      }
    });
    const dormantPerCallMs = dormant.normalisedMs / N;
    // Real budget <= 0.02 ms; Rule-9 10x CI limit = 0.20 ms.
    expect(dormantPerCallMs).toBeLessThanOrEqual(0.2);

    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        document.dispatchEvent(
          new CustomEvent(FAUNA_GUIDE_EVENT, {
            detail: {
              ...SAMPLE_GUIDE,
              quietObserve: (i & 1) === 1,
            },
          }),
        );
      }
    });
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[fauna-guide/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.020 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.200 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.20 ms; Rule-9 10x CI limit = 2.0 ms.
    expect(activePerCallMs).toBeLessThanOrEqual(2.0);
  });
});
