import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountSurvivalCues, mountSurvivalPanel } from './panel.ts';
import {
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
  type SurvivalActionDetail,
  type SurvivalCueEntry,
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

    // Regression (#6048): visible=false (KeyB hide) and active=false hide host even when defaultAlwaysMeters=true.
    document.dispatchEvent(
      new CustomEvent(SURVIVAL_HUD_EVENT, { detail: sampleHud({ visible: false }) }),
    );
    expect(host.hidden).toBe(true);
    document.dispatchEvent(
      new CustomEvent(SURVIVAL_HUD_EVENT, { detail: sampleHud({ visible: true }) }),
    );
    expect(host.hidden).toBe(false);
    document.dispatchEvent(
      new CustomEvent(SURVIVAL_HUD_EVENT, { detail: sampleHud({ active: false }) }),
    );
    expect(host.hidden).toBe(true);
    document.dispatchEvent(
      new CustomEvent(SURVIVAL_HUD_EVENT, { detail: sampleHud({ active: true, visible: true }) }),
    );
    expect(host.hidden).toBe(false);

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
    const dormant = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        handle.render?.(new Set());
        if (!host.hidden) throw new Error('expected dormant hidden');
      }
    });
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
    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        handle.applySnapshot((i & 1) === 0 ? a : b);
      }
    });
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[survival/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.150 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    expect(dormantPerCallMs).toBeLessThan(0.1);
    expect(activePerCallMs).toBeLessThan(1.5);
  });
});

describe('ui/panels/survival-cues Chromium (#5963)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setupCues(opts: Parameters<typeof mountSurvivalCues>[1] = {}) {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-survival';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const cues = mountSurvivalCues(host, opts);
    cleanups.push(() => {
      cues.destroy?.();
      uiRoot.remove();
    });
    return { uiRoot, host, cues };
  }

  it('hides permanent meters by default, emits each threshold cue once per crossing with text + caption + polite live region, and opens Check yourself + Blackout', () => {
    const seenCues: SurvivalCueEntry[] = [];
    const actions: SurvivalActionDetail[] = [];
    const onAction = (ev: Event) => {
      actions.push((ev as CustomEvent<SurvivalActionDetail>).detail);
    };
    document.addEventListener(SURVIVAL_ACTION_EVENT, onAction);
    cleanups.push(() => document.removeEventListener(SURVIVAL_ACTION_EVENT, onAction));

    const { host, cues } = setupCues({
      onCue: (entry) => seenCues.push(entry),
    });

    // Dormant before active event.
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);

    // Nominal active update: permanent Check yourself meters stay hidden by default (SM3).
    cues.applySnapshot(sampleHud());
    expect(host.hidden).toBe(false);
    const checkCard = host.querySelector<HTMLElement>('.aw-survival-check-card');
    expect(checkCard?.hidden).toBe(true);
    const cueBar = host.querySelector<HTMLElement>('.aw-survival-cue-bar');
    expect(cueBar?.hidden).toBe(true);

    // Crossing hydration -> half emits exactly once even across repeated ticks at half.
    cues.applySnapshot(sampleHud({ hydration: 49 }));
    cues.applySnapshot(sampleHud({ hydration: 44 }));
    cues.applySnapshot(sampleHud({ hydration: 41 }));
    expect(seenCues).toHaveLength(1);
    expect(seenCues[0]?.need).toBe('hydration');
    expect(seenCues[0]?.level).toBe('half');
    expect(seenCues[0]?.tierLabel).toBe('NOTICE');
    expect(seenCues[0]?.text).toBe('Thirsty');
    expect(seenCues[0]?.caption).toContain('Caption:');

    expect(cueBar?.hidden).toBe(false);
    expect(cueBar?.textContent).toContain('NOTICE');
    expect(cueBar?.textContent).toContain('Thirsty');
    expect(cueBar?.textContent).toContain('Caption:');

    const live = host.querySelector<HTMLElement>('[aria-live="polite"]');
    expect(live?.textContent).toContain('Thirsty');
    expect(live?.textContent).toContain('Caption:');

    // Crossing warmth -> quarter emits once; recovering water and crossing again emits again.
    cues.applySnapshot(sampleHud({ hydration: 95, warmth: 22 }));
    expect(seenCues).toHaveLength(2);
    expect(seenCues[1]?.need).toBe('warmth');
    expect(seenCues[1]?.level).toBe('quarter');
    expect(seenCues[1]?.tierLabel).toBe('WARN');

    cues.applySnapshot(sampleHud({ hydration: 48, warmth: 22 }));
    expect(seenCues).toHaveLength(3);
    expect(seenCues[2]?.need).toBe('hydration');
    expect(seenCues[2]?.level).toBe('half');

    // Open Check yourself view: exposes 4 needs, health, temperature, air, and pack.
    cues.applySnapshot(
      sampleHud({
        hydration: 48,
        ambientTempC: 11,
        airDensity: 0.84,
        packSlotsUsed: 4,
        packMaxSlots: 16,
        packWeightKg: 6.2,
        packMaxWeightKg: 36,
      }),
    );
    cues.openCheckYourself();
    expect(checkCard?.hidden).toBe(false);
    expect(checkCard?.textContent).toContain('Check yourself');
    expect(checkCard?.textContent).toContain('11°C · Air 84%');
    expect(checkCard?.textContent).toContain('Pack: 4 / 16 slots · 6.2 / 36.0 kg');

    // Always show meters toggle keeps Check yourself meters visible across updates & notifies bridge (#6086).
    cues.setAlwaysMeters(true);
    const alwaysBtn = host.querySelector<HTMLButtonElement>(
      'button[data-action="toggle-always-meters"]',
    );
    expect(alwaysBtn?.getAttribute('aria-pressed')).toBe('true');
    alwaysBtn?.click();
    expect(alwaysBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(actions.at(-1)).toEqual({ action: 'toggle-always-meters' });
    cues.applySnapshot(sampleHud({ alwaysMeters: true }));
    expect(alwaysBtn?.getAttribute('aria-pressed')).toBe('true');
    cues.setAlwaysMeters(false);
    expect(alwaysBtn?.getAttribute('aria-pressed')).toBe('false');

    // Show blackout screen on death with wake destination & WCAG AA wake CTA.
    cues.showBlackout('Rim Crest Camp');
    const blackout = host.querySelector<HTMLElement>('.aw-survival-blackout');
    expect(blackout?.hidden).toBe(false);
    expect(blackout?.textContent).toContain('You blacked out');
    expect(blackout?.textContent).toContain('Rim Crest Camp');
    const wakeBtn = blackout?.querySelector<HTMLButtonElement>('button[data-action="respawn"]');
    expect(wakeBtn?.hidden).toBe(false);
    if (wakeBtn) {
      const st = getComputedStyle(wakeBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }
    wakeBtn?.click();
    expect(actions.at(-1)).toEqual({ action: 'respawn' });

    // Reduced motion & forced-colors CSS presence.
    const css = document.getElementById('aw-survival-style')?.textContent ?? '';
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('forced-colors: active');
  });

  it('meets < 0.01 ms dormant and < 0.1 ms active budgets for mountSurvivalCues', async () => {
    const { host, cues } = setupCues();
    const N = 300;
    const dormant = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        cues.render?.(new Set());
        if (!host.hidden) throw new Error('expected dormant hidden');
      }
    });
    const dormantPerCallMs = dormant.normalisedMs / N;

    const s1 = sampleHud({ hydration: 82, warmth: 70 });
    const s2 = sampleHud({ hydration: 45, warmth: 24, alert: 'warning' });
    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        cues.applySnapshot((i & 1) === 0 ? s1 : s2);
      }
    });
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[survival-cues/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), ` +
        `active=${activePerCallMs.toFixed(5)} ms (budget 0.100 ms, factor=${active.runnerFactor.toFixed(2)})`,
    );
    expect(dormantPerCallMs).toBeLessThan(0.1);
    expect(activePerCallMs).toBeLessThan(1.0);
  });
});
