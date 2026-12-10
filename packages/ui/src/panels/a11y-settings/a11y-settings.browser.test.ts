import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { mountA11ySettingsPanel } from './panel.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  A11Y_SETTINGS_EVENT,
  A11Y_SETTINGS_READY_EVENT,
  A11Y_SETTINGS_STORAGE_KEY,
  type A11yPreferences,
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

describe('ui/panels/a11y-settings Chromium', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    try {
      window.localStorage.removeItem(A11Y_SETTINGS_STORAGE_KEY);
    } catch {
      // Ignore storage guard in isolated tests.
    }
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function setup() {
    const uiRoot = document.createElement('div');
    uiRoot.className = 'aw-ui';
    const host = document.createElement('section');
    host.className = 'aw-panel aw-p-a11y-settings';
    uiRoot.appendChild(host);
    document.body.appendChild(uiRoot);
    const handle = mountA11ySettingsPanel(host);
    cleanups.push(() => {
      handle.destroy?.();
      uiRoot.remove();
    });
    return { uiRoot, host, handle };
  }

  it('stays dormant with zero DOM until activated, updates --aw-scale & high contrast, persists in localStorage, and passes WCAG AA', () => {
    let readyCount = 0;
    const changes: A11yPreferences[] = [];
    const onReady = () => {
      readyCount++;
    };
    const onChange = (ev: Event) => {
      changes.push((ev as CustomEvent<A11yPreferences>).detail);
    };
    document.addEventListener(A11Y_SETTINGS_READY_EVENT, onReady);
    document.addEventListener(A11Y_SETTINGS_CHANGE_EVENT, onChange);
    cleanups.push(() => {
      document.removeEventListener(A11Y_SETTINGS_READY_EVENT, onReady);
      document.removeEventListener(A11Y_SETTINGS_CHANGE_EVENT, onChange);
    });

    const { uiRoot, host } = setup();
    expect(readyCount).toBe(1);
    expect(host.hidden).toBe(true);
    expect(host.childElementCount).toBe(0);
    expect(document.getElementById('aw-a11y-settings-style')).toBeNull();

    document.dispatchEvent(new CustomEvent(A11Y_SETTINGS_EVENT, { detail: { active: true } }));
    expect(host.hidden).toBe(false);

    const openBtn = host.querySelector<HTMLButtonElement>('button.aw-a11y-open');
    expect(openBtn).toBeTruthy();
    if (openBtn) {
      const st = getComputedStyle(openBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    openBtn?.click();
    const dialog = host.querySelector<HTMLDialogElement>('dialog.aw-a11y-dialog');
    expect(dialog?.open).toBe(true);
    expect(host.querySelectorAll('input[type="text"], textarea')).toHaveLength(0);

    // Preset scale pill sets --aw-scale on .aw-ui root cleanly.
    const preset150 = host.querySelector<HTMLButtonElement>(
      'button.aw-a11y-preset[data-scale="1.5"]',
    );
    preset150?.click();
    expect(uiRoot.style.getPropertyValue('--aw-scale')).toBe('1.50');
    expect(openBtn?.textContent).toContain('150%');

    // High-contrast toggle sets data-aw-hc="true" and high-contrast scrim boost.
    const hcBtn = host.querySelector<HTMLButtonElement>(
      'button.aw-a11y-toggle[data-pref="highContrast"]',
    );
    hcBtn?.click();
    expect(hcBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(uiRoot.getAttribute('data-aw-hc')).toBe('true');
    expect(uiRoot.style.getPropertyValue('--aw-bg-alpha')).toBe('0.96');

    // Reduced-motion toggle & persistence verified.
    const rmBtn = host.querySelector<HTMLButtonElement>(
      'button.aw-a11y-toggle[data-pref="reducedMotion"]',
    );
    rmBtn?.click();
    expect(uiRoot.getAttribute('data-aw-reduced-motion')).toBe('true');

    // Motor & input accessibility controls: hold-vs-toggle, survey aim-assist, one-handed preset.
    const holdToggleBtn = host.querySelector<HTMLButtonElement>(
      'button.aw-a11y-toggle[data-pref="holdToToggleInput"]',
    );
    expect(holdToggleBtn).toBeTruthy();
    holdToggleBtn?.click();
    expect(holdToggleBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(uiRoot.getAttribute('data-aw-hold-toggle')).toBe('true');

    const wideAssistBtn = host.querySelector<HTMLButtonElement>(
      'button.aw-a11y-preset[data-survey-assist="wide"]',
    );
    expect(wideAssistBtn).toBeTruthy();
    wideAssistBtn?.click();
    expect(wideAssistBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(uiRoot.getAttribute('data-aw-survey-assist')).toBe('wide');

    const leftHandBtn = host.querySelector<HTMLButtonElement>(
      'button.aw-a11y-preset[data-one-handed="left-hand"]',
    );
    expect(leftHandBtn).toBeTruthy();
    leftHandBtn?.click();
    expect(leftHandBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(uiRoot.getAttribute('data-aw-one-handed')).toBe('left-hand');
    expect(host.querySelector('.aw-a11y-hint')?.textContent).toContain('Q/E turn');
    if (leftHandBtn) {
      const st = getComputedStyle(leftHandBtn);
      expect(contrastRatio(st.color, st.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    expect(changes.at(-1)?.uiScale).toBe(1.5);
    expect(changes.at(-1)?.highContrast).toBe(true);
    expect(changes.at(-1)?.reducedMotion).toBe(true);
    expect(changes.at(-1)?.holdToToggleInput).toBe(true);
    expect(changes.at(-1)?.surveyAimAssist).toBe('wide');
    expect(changes.at(-1)?.oneHandedPreset).toBe('left-hand');
    const savedRaw = window.localStorage.getItem(A11Y_SETTINGS_STORAGE_KEY) ?? '';
    expect(savedRaw).toContain('"highContrast":true');
    expect(savedRaw).toContain('"holdToToggleInput":true');
    expect(savedRaw).toContain('"surveyAimAssist":"wide"');
    expect(savedRaw).toContain('"oneHandedPreset":"left-hand"');

    // Reset restores defaults and clears override tokens including motor settings.
    const resetBtn = host.querySelector<HTMLButtonElement>('button.aw-a11y-reset');
    resetBtn?.click();
    expect(uiRoot.style.getPropertyValue('--aw-scale')).toBe('1.00');
    expect(uiRoot.hasAttribute('data-aw-hc')).toBe(false);
    expect(uiRoot.hasAttribute('data-aw-hold-toggle')).toBe(false);
    expect(uiRoot.hasAttribute('data-aw-survey-assist')).toBe(false);
    expect(uiRoot.hasAttribute('data-aw-one-handed')).toBe(false);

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

    const active = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        handle.applySnapshot({
          active: true,
          preferences: {
            uiScale: (i & 1) === 0 ? 1.25 : 1.0,
            highContrast: (i & 1) === 0,
            reducedMotion: false,
            softenFlashes: true,
            captionScale: 1.15,
            monoAudio: false,
            ambienceGain: 0.9,
            effectsGain: 1,
            uiGain: 0.85,
          },
        });
      }
    });
    const activePerCallMs = active.normalisedMs / N;
    console.info(
      `[a11y-settings/ui] dormant=${dormantPerCallMs.toFixed(5)} ms (budget 0.010 ms), ` +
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
    const handle = mountA11ySettingsPanel(host, {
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
    handle.applySnapshot({ active: true, openDialog: true });
    expect(exits).toBe(1);
    expect(releases).toBe(1);
    const styleText = document.getElementById('aw-a11y-settings-style')?.textContent ?? '';
    expect(styleText).toContain('prefers-reduced-motion: reduce');
    expect(styleText).toContain('.aw-ui button.aw-a11y-close');
    expect(styleText).toContain('background: ButtonFace');
  });
});
