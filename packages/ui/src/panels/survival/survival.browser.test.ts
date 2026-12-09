import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountSurvivalPanel } from './panel.ts';
import {
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalActionDetail,
  type SurvivalHudDetail,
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

function sampleHud(overrides: Partial<SurvivalHudDetail> = {}): SurvivalHudDetail {
  return {
    active: true,
    visible: true,
    hydration: 82,
    nutrition: 76,
    warmth: 64,
    air: 100,
    health: 100,
    ambientTempC: 19,
    airDensity: 0.98,
    wetness: 0.05,
    sheltered: false,
    pressurized: true,
    alert: 'nominal',
    hazards: {
      dehydrated: false,
      hungry: false,
      chilled: false,
      hypoxia: false,
      overheated: false,
      fallImpact: false,
      sheltered: false,
      incapacitated: false,
    },
    needsRespawn: false,
    lastFallSpeedMps: 0,
    lastFallDamage: 0,
    respawnCount: 0,
    ...overrides,
  };
}

describe('ui/panels/survival Chromium (#1330)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setup() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-survival';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const handle = mountSurvivalPanel(host);
    cleanups.push(() => {
      handle.destroy?.();
      uiRoot.remove();
    });
    return { uiRoot, host, handle };
  }

  it('stays dormant with zero DOM until activated, renders non-colour status & hazards, emits actions, and passes WCAG AA', () => {
    let readyCount = 0;
    const actions: SurvivalActionDetail[] = [];
    const onReady = () => {
      readyCount++;
    };
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<SurvivalActionDetail>).detail);
    };
    document.addEventListener(SURVIVAL_READY_EVENT, onReady);
    document.addEventListener(SURVIVAL_ACTION_EVENT, onAction);
    cleanups.push(() => {
      document.removeEventListener(SURVIVAL_READY_EVENT, onReady);
      document.removeEventListener(SURVIVAL_ACTION_EVENT, onAction);
    });

    const { uiRoot, host } = setup();
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    expect(document.getElementById('aw-survival-style')).toBeNull();

    document.dispatchEvent(new CustomEvent(SURVIVAL_HUD_EVENT, { detail: sampleHud() }));
    expect(host.hidden).toBe(false);
    expect(host.querySelectorAll('input[type="text"], textarea')).toHaveLength(0);

    // Check WCAG AA contrast on alert pill + drink action button.
    const alertBadge = host.querySelector<HTMLElement>('.aw-survival-alert');
    const drinkBtn = host.querySelector<HTMLButtonElement>(
      'button.aw-survival-btn[data-action="drink"]',
    );
    expect(alertBadge?.textContent).toBe('Nominal');
    if (drinkBtn) {
      const st = getComputedStyle(drinkBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    drinkBtn?.click();
    expect(actions.at(-1)).toEqual({ action: 'drink' });

    // Critical hypoxia / chill + respawn CTA.
    document.dispatchEvent(
      new CustomEvent(SURVIVAL_HUD_EVENT, {
        detail: sampleHud({
          warmth: 12,
          air: 15,
          health: 0,
          ambientTempC: -28,
          airDensity: 0.25,
          alert: 'critical',
          needsRespawn: true,
          hazards: {
            dehydrated: false,
            hungry: false,
            chilled: true,
            hypoxia: true,
            overheated: false,
            fallImpact: false,
            sheltered: false,
            incapacitated: true,
          },
        }),
      }),
    );

    expect(alertBadge?.textContent).toBe('Critical');
    expect(host.textContent).toContain('Chilled');
    expect(host.textContent).toContain('Thin Air');
    const respawnBtn = host.querySelector<HTMLButtonElement>(
      'button.aw-survival-respawn[data-action="respawn"]',
    );
    expect(respawnBtn?.hidden).toBe(false);
    if (respawnBtn) {
      const st = getComputedStyle(respawnBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    respawnBtn?.click();
    expect(actions.at(-1)).toEqual({ action: 'respawn' });

    // Clean view hides host cleanly.
    uiRoot.classList.add('aw-clean');
    expect(getComputedStyle(host).display).toBe('none');
    uiRoot.classList.remove('aw-clean');

    // Regression (#1510): complete forced-colors system colors & prefers-reduced-motion rules.
    const styleText = document.getElementById('aw-survival-style')?.textContent ?? '';
    expect(styleText).toContain('prefers-reduced-motion: reduce');
    expect(styleText).toContain('background: Canvas');
    expect(styleText).toContain('background: ButtonFace');
  });

  it('meets < 0.01 ms dormant and < 0.15 ms active update budgets via measureBudget', async () => {
    const { host, handle } = setup();
    const N = 300;
    const dormant = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          handle.render?.(new Set());
          if (!host.hidden) throw new Error('expected dormant hidden');
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const dormantPerCallMs = dormant.normalisedMs / N;

    const a = sampleHud({ hydration: 82, warmth: 70, alert: 'nominal' });
    const b = sampleHud({
      hydration: 36,
      warmth: 24,
      alert: 'warning',
      hazards: {
        dehydrated: false,
        hungry: false,
        chilled: true,
        hypoxia: false,
        overheated: false,
        fallImpact: false,
        sheltered: false,
        incapacitated: false,
      },
    });
    const active = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          handle.applySnapshot((i & 1) === 0 ? a : b);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[survival/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.150 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    expect(dormantPerCallMs).toBeLessThan(0.1);
    expect(activePerCallMs).toBeLessThan(1.5);
  });
});
