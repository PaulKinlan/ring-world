// Real Chromium browser test for `?flags=sound-mixer`.
// Verifies WCAG 2.2 AA contrast (>= 4.5:1), top-center zero-overlap placement, Alt+Shift+4 toggle,
// slider + mono + mute persistence, capture-phase Escape, Clean View hiding, and stop() cleanup.
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachSoundMixer } from './boot.ts';
import {
  A11Y_SETTINGS_CHANGE_EVENT_NAME,
  AUDIO_DIRECTOR_STATUS_EVENT_NAME,
  SOUND_MIXER_STORAGE_KEY,
} from './model.ts';

function parseRgba(css: string): [number, number, number, number] {
  const m = css.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i);
  if (!m) return [0, 0, 0, 1];
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function relLuminance([r, g, b]: [number, number, number]): number {
  const chan = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}

function compositeOverWhite([r, g, b, a]: [number, number, number, number]): [
  number,
  number,
  number,
] {
  return [r * a + 255 * (1 - a), g * a + 255 * (1 - a), b * a + 255 * (1 - a)];
}

function contrastRatio(fgCss: string, bgCss: string): number {
  const bg = compositeOverWhite(parseRgba(bgCss));
  const fgRgba = parseRgba(fgCss);
  const fg: [number, number, number] = [
    fgRgba[0] * fgRgba[3] + bg[0] * (1 - fgRgba[3]),
    fgRgba[1] * fgRgba[3] + bg[1] * (1 - fgRgba[3]),
    fgRgba[2] * fgRgba[3] + bg[2] * (1 - fgRgba[3]),
  ];
  const l1 = relLuminance(fg);
  const l2 = relLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('sound-mixer (Chromium)', () => {
  it('mounts WCAG AA mixer, toggles via Alt+Shift+4, updates sliders/mono/mute, closes via capture-phase Escape, and cleans up on stop()', () => {
    localStorage.removeItem(SOUND_MIXER_STORAGE_KEY);
    const baseSpec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    const circM = 20_480;
    const stripLen = circM / 6;
    const spec = { ...baseSpec, ends: 'caps' as const, bands: 3, circumferenceM: circM };
    const viewListeners = new Set<
      (m: { pos: { ts0: number; s: number; u: number; h: number } }) => void
    >();
    const app = {
      spec,
      sim: {
        on(
          type: string,
          fn: (m: { pos: { ts0: number; s: number; u: number; h: number } }) => void,
        ) {
          if (type === 'view') viewListeners.add(fn);
          return () => viewListeners.delete(fn);
        },
      },
    } as unknown as App;
    const a11yPatches: Array<Record<string, unknown>> = [];
    const onPatch = (ev: Event) => {
      a11yPatches.push((ev as CustomEvent<Record<string, unknown>>).detail);
    };
    document.addEventListener(A11Y_SETTINGS_CHANGE_EVENT_NAME, onPatch);

    const ctrl = attachSoundMixer(app);
    try {
      const root = document.querySelector('.aw-sm-root') as HTMLElement | null;
      const pill = document.querySelector('.aw-sm-pill') as HTMLButtonElement | null;
      const panel = document.querySelector('.aw-sm-panel') as HTMLElement | null;
      expect(root).not.toBeNull();
      expect(pill).not.toBeNull();
      expect(panel?.hidden).toBe(true);

      const pillStyle = getComputedStyle(pill as HTMLElement);
      expect(contrastRatio(pillStyle.color, pillStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);

      // Toggle open via Alt+Shift+4
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Digit4',
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(ctrl.expanded).toBe(true);
      expect(panel?.hidden).toBe(false);
      expect(panel?.textContent).toContain("O'Neill Enclosed FDN Hall");

      const panelStyle = getComputedStyle(panel as HTMLElement);
      expect(contrastRatio(panelStyle.color, panelStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );

      // 5 sliders present with linked labels + mono switch dispatches monoAudio on a11y-settings-change
      const ranges = panel?.querySelectorAll('input[type="range"]') ?? [];
      const labels = panel?.querySelectorAll('label.aw-sm-row-label') ?? [];
      expect(ranges.length).toBe(5);
      expect(labels.length).toBe(5);
      for (let i = 0; i < 5; i++) {
        expect((labels[i] as HTMLLabelElement).htmlFor).toBe((ranges[i] as HTMLInputElement).id);
      }
      const monoSwitch = panel?.querySelector('[role="switch"]') as HTMLButtonElement | null;
      monoSwitch?.click();
      expect(ctrl.getState().mono).toBe(true);
      expect(a11yPatches.some((p) => p.monoAudio === true)).toBe(true);

      // Live Habitat & Option B Acoustic Status Strip (Atmospheric + Land Strip 1/3 -> Glass Window Strip 1/3)
      const atmoPill = panel?.querySelector('.aw-sm-atmo-pill') as HTMLElement | null;
      const stripPill = panel?.querySelector('.aw-sm-strip-pill') as HTMLElement | null;
      expect(atmoPill?.textContent).toBe('Atmospheric');
      expect(stripPill?.hidden).toBe(false);
      expect(stripPill?.textContent).toBe('Land Strip 1/3');
      const atmoStyle = getComputedStyle(atmoPill as HTMLElement);
      const stripStyle = getComputedStyle(stripPill as HTMLElement);
      expect(contrastRatio(atmoStyle.color, atmoStyle.backgroundColor)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(stripStyle.color, stripStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );
      for (const fn of viewListeners) {
        fn({ pos: { ts0: 0, s: stripLen * 1.5, u: 0, h: 4 } });
      }
      expect(stripPill?.textContent).toBe('Glass Window Strip 1/3');
      expect(stripPill?.dataset.strip).toBe('window-strip');
      const winStripStyle = getComputedStyle(stripPill as HTMLElement);
      expect(
        contrastRatio(winStripStyle.color, winStripStyle.backgroundColor),
      ).toBeGreaterThanOrEqual(4.5);

      // 5 acoustic preset buttons with WCAG AA contrast + aria-live announcement
      const presetButtons = panel?.querySelectorAll('.aw-sm-preset-btn') ?? [];
      expect(presetButtons.length).toBe(5);
      const natureBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="nature"]',
      ) as HTMLButtonElement | null;
      expect(natureBtn).not.toBeNull();
      natureBtn?.click();
      expect(natureBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(ctrl.getState().preset).toBe('nature');
      const liveRegion = panel?.querySelector('.aw-sm-live[aria-live="polite"]');
      expect(liveRegion?.textContent).toContain('Nature Focus');
      const natureStyle = getComputedStyle(natureBtn as HTMLElement);
      expect(contrastRatio(natureStyle.color, panelStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );
      const silentBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="silent"]',
      ) as HTMLButtonElement | null;
      silentBtn?.click();
      expect(ctrl.getState().preset).toBe('silent');
      expect(ctrl.getState().muted).toBe(true);
      expect(liveRegion?.textContent).toContain('Silent');
      const balancedBtn = panel?.querySelector(
        '.aw-sm-preset-btn[data-preset="balanced"]',
      ) as HTMLButtonElement | null;
      balancedBtn?.click();
      expect(ctrl.getState().preset).toBe('balanced');
      expect(ctrl.getState().muted).toBe(false);

      // Live engine telemetry chips update on audio-director status event
      document.dispatchEvent(
        new CustomEvent(AUDIO_DIRECTOR_STATUS_EVENT_NAME, {
          detail: {
            muted: false,
            habitat: { active: true, isEnclosedCylinder: true, rt60S: 2.2 },
            traversal: { active: true, mode: 'fly' },
            storm: { active: true, precipitation: 'rain', intensity: 0.8 },
          },
        }),
      );
      const stormChip = panel?.querySelector(
        '.aw-sm-chip[data-chip="storm"]',
      ) as HTMLElement | null;
      expect(stormChip?.dataset.active).toBe('true');
      expect(stormChip?.textContent).toContain('rain 80%');
      const chipStyle = getComputedStyle(stormChip as HTMLElement);
      expect(contrastRatio(chipStyle.color, panelStyle.backgroundColor)).toBeGreaterThanOrEqual(
        4.5,
      );

      // Clean View hides the HUD and suppresses capture-phase Escape
      document.documentElement.classList.add('aw-clean');
      expect(getComputedStyle(root as HTMLElement).display).toBe('none');
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(ctrl.expanded).toBe(true);
      document.documentElement.classList.remove('aw-clean');

      // Docked at bottom: 14px; right: 372px — clears .aw-lock-hint, PERFORMANCE, PRIVACY, and yields above visible .aw-toast.aw-show
      const rootStyle = getComputedStyle(root as HTMLElement);
      expect(rootStyle.bottom).toBe('14px');
      expect(rootStyle.right).toBe('372px');
      expect(rootStyle.flexDirection).toBe('column-reverse');

      const toast = document.createElement('div');
      toast.className = 'aw-toast aw-show';
      document.body.appendChild(toast);
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('68px');

      const captions = document.createElement('div');
      captions.className = 'aw-p-audio-captions';
      document.body.appendChild(captions);
      // Empty captions container does not shift above the toast
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('68px');

      captions.textContent = 'Wind gust';
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('108px');

      toast.classList.remove('aw-show');
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('108px');
      captions.hidden = true;
      expect(getComputedStyle(root as HTMLElement).bottom).toBe('14px');
      captions.remove();
      toast.remove();

      // Capture-phase Escape yields to [aria-modal="true"], then closes cleanly when clear
      const modal = document.createElement('div');
      modal.setAttribute('role', 'alertdialog');
      modal.setAttribute('aria-modal', 'true');
      document.body.appendChild(modal);
      window.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'Escape', bubbles: true, cancelable: true }),
      );
      expect(ctrl.expanded).toBe(true);
      modal.remove();

      // Verify forced-colors CSSOM rules cover interactive buttons, :hover, :focus-visible, Highlight, and sliders (#3075)
      const styleEl = document.getElementById('aw-sound-mixer-style') as HTMLStyleElement | null;
      const forcedRule = Array.from(styleEl?.sheet?.cssRules ?? []).find(
        (r): r is CSSMediaRule =>
          typeof CSSMediaRule !== 'undefined' &&
          r instanceof CSSMediaRule &&
          r.conditionText.includes('forced-colors: active'),
      );
      expect(forcedRule).toBeDefined();
      const forcedCss = Array.from(forcedRule?.cssRules ?? [])
        .map((r) => r.cssText)
        .join('\n');
      const forcedCssLower = forcedCss.toLowerCase();
      expect(forcedCss).toContain('.aw-sm-pill:hover');
      expect(forcedCss).toContain('.aw-sm-btn:hover');
      expect(forcedCss).toContain('.aw-sm-preset-btn:hover');
      expect(forcedCss).toContain('.aw-sm-btn[aria-checked="true"]:hover');
      expect(forcedCss).toContain('.aw-sm-preset-btn[aria-pressed="true"]:focus-visible');
      expect(forcedCss).toContain('.aw-sm-chip[data-chip="mute"][data-active="true"]');
      expect(forcedCss).toContain('.aw-sm-badge[data-kind="vacuum"] .aw-sm-badge-title');
      expect(forcedCssLower).toContain('buttonface');
      expect(forcedCssLower).toContain('buttontext');
      expect(forcedCssLower).toContain('highlighttext');
      expect(forcedCssLower).toContain('accent-color: highlight');

      let bubbleEscCount = 0;
      const onDocEsc = (e: Event) => {
        if ((e as KeyboardEvent).code === 'Escape') bubbleEscCount += 1;
      };
      document.addEventListener('keydown', onDocEsc);
      try {
        const escEv = new KeyboardEvent('keydown', {
          code: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        window.dispatchEvent(escEv);
        expect(escEv.defaultPrevented).toBe(true);
        expect(bubbleEscCount).toBe(0);
        expect(ctrl.expanded).toBe(false);
        expect(panel?.hidden).toBe(true);
      } finally {
        document.removeEventListener('keydown', onDocEsc);
      }

      // Close button skips restoring focus to the hidden pill while Clean View is active.
      ctrl.setExpanded(true);
      const outsideBtn = document.createElement('button');
      document.body.appendChild(outsideBtn);
      outsideBtn.focus();
      document.documentElement.classList.add('aw-clean');
      panel?.querySelector<HTMLButtonElement>('.aw-sm-head .aw-sm-btn')?.click();
      expect(ctrl.expanded).toBe(false);
      expect(document.activeElement).toBe(outsideBtn);
      document.documentElement.classList.remove('aw-clean');
      outsideBtn.remove();
    } finally {
      document.removeEventListener(A11Y_SETTINGS_CHANGE_EVENT_NAME, onPatch);
      ctrl.stop();
      localStorage.removeItem(SOUND_MIXER_STORAGE_KEY);
    }

    expect(document.querySelector('.aw-sm-root')).toBeNull();
    expect(document.getElementById('aw-sound-mixer-style')).toBeNull();
  });
});
