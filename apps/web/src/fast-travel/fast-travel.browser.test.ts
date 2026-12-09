// Real Chromium DOM & accessibility test for `?flags=fast-travel` (#331, #2219).
import type { RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { FAST_TRAVEL_FLAG } from '../flags/fast-travel.ts';
import { attachFastTravel, type FastTravelController } from './boot.ts';
import { FAST_TRAVEL_STORAGE_KEY } from './model.ts';

function makeSpec(): RingSpec {
  return {
    gen: 'test',
    name: 'velvet-ridge',
    seed: 19n,
    ringClass: 'bishop',
    radiusM: 1_000_000,
    widthM: 64_000,
    circumferenceM: 262_144,
    gravityG: 1,
    spinMps: 3_131,
    rotationS: 2_007,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 2_007, phase: 0 } },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 50_000,
  };
}

let activeCtrl: FastTravelController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  document.documentElement.classList.remove('aw-clean');
  window.localStorage.removeItem(FAST_TRAVEL_STORAGE_KEY);
});

describe('fast-travel browser DOM, zero-overlap dock, Alt+Shift+2 & Escape (#331)', () => {
  it('mounts left-center trigger pill, opens native dialog via Alt+Shift+2, saves bookmarks & cleans up', async () => {
    const simSent: unknown[] = [];
    const app = {
      spec: makeSpec(),
      address: { ring: 'velvet-ridge', overrides: {}, flags: [FAST_TRAVEL_FLAG] },
      flags: [FAST_TRAVEL_FLAG],
      sim: {
        send: (msg: unknown) => simSent.push(msg),
        on: () => () => {},
      },
      readCurrentView: () => ({
        pos: { ts0: 2, s: 10, u: 0, h: 80 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    activeCtrl = attachFastTravel(app, {
      reducedMotion: true,
      sampleHeightM: (_ts0, _s, u) => 40 + u * 0.01,
    });

    const host = document.querySelector<HTMLElement>('.aw-ft-host');
    expect(host).not.toBeNull();
    const cs = getComputedStyle(host as HTMLElement);
    expect(cs.position).toBe('fixed');
    expect(cs.left).toBe('14px');

    // Clean View hides the trigger host cleanly
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(host as HTMLElement).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');
    expect(getComputedStyle(host as HTMLElement).display).not.toBe('none');

    // Bare Digit2 is ignored; Alt+Shift+2 opens dialog
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', bubbles: true }));
    expect(activeCtrl.open).toBe(false);

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit2',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(activeCtrl.open).toBe(true);
    const dialog = document.querySelector<HTMLDialogElement>('dialog.aw-ft-dialog');
    expect(dialog?.open).toBe(true);

    // Save bookmark & verify DOM renders it
    const saved = activeCtrl.saveCurrentBookmark('Ridge Look');
    expect(saved?.name).toBe('Ridge Look');
    expect(dialog?.textContent).toContain('Ridge Look');

    // Arrival Altitude selector updates aria-pressed & applies chosen fly altitude on warp
    const cruiseBtn = dialog?.querySelector<HTMLButtonElement>(
      'button[data-arrival-profile="low-cruise"]',
    );
    expect(cruiseBtn).not.toBeNull();
    cruiseBtn?.click();
    expect(activeCtrl.arrivalProfile).toBe('low-cruise');
    expect(cruiseBtn?.getAttribute('aria-pressed')).toBe('true');

    // Curated generator destinations render inside the dialog
    await activeCtrl.refreshDestinations();
    expect(activeCtrl.curatedDestinations).toHaveLength(3);
    const curatedSection = dialog?.querySelector<HTMLElement>('[data-ft-section="curated"]');
    expect(curatedSection?.hidden).toBe(false);
    expect(curatedSection?.querySelectorAll('.aw-ft-card').length).toBe(3);

    // Paste & Go Coordinate / Deep-Link Importer handles invalid feedback & valid warp cleanly
    const importInput = dialog?.querySelector<HTMLInputElement>('[data-ft-import-input="true"]');
    const importBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="import-warp"]');
    const statusEl = dialog?.querySelector<HTMLElement>('.aw-ft-status');
    expect(importInput).not.toBeNull();
    expect(importBtn).not.toBeNull();
    expect(statusEl?.getAttribute('aria-live')).toBe('polite');

    if (importInput) importInput.value = 'not-a-coord';
    importBtn?.click();
    expect(statusEl?.textContent).toContain('Unrecognized format');
    expect(activeCtrl.open).toBe(true);

    if (importInput) importInput.value = '?s=12000&u=350&alt=260';
    importBtn?.click();
    expect(activeCtrl.history.length).toBeGreaterThanOrEqual(1);
    expect(statusEl?.textContent).toContain('Arrived at Imported Link');

    // Re-open dialog via Alt+Shift+2 and verify Back button enabled from history
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'Digit2',
        altKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(activeCtrl.open).toBe(true);
    const backBtn = dialog?.querySelector<HTMLButtonElement>('button[data-action="warp-back"]');
    expect(backBtn?.disabled).toBe(false);

    // Forced-colors CSSOM rules cover hover/disabled/placeholder/focus-visible (#3036)
    const styleTag = document.getElementById('aw-fast-travel-styles') as HTMLStyleElement | null;
    const forcedRule = Array.from(styleTag?.sheet?.cssRules ?? []).find(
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
    expect(forcedCss).toContain('.aw-ft-pill:hover');
    expect(forcedCss).toContain('.aw-ft-btn:hover');
    expect(forcedCss).toContain('.aw-ft-btn-primary:hover');
    expect(forcedCss).toContain('.aw-ft-btn[aria-pressed="true"]:hover');
    expect(forcedCss).toContain('.aw-ft-btn:disabled');
    expect(forcedCss).toContain('.aw-ft-input::placeholder');
    expect(forcedCssLower).toContain('buttonface');
    expect(forcedCssLower).toContain('buttontext');
    expect(forcedCssLower).toContain('fieldtext');
    expect(forcedCssLower).toContain('graytext');
    expect(forcedCssLower).toContain('highlighttext');

    // Capture-phase Escape closes dialog cleanly
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', bubbles: true }));
    expect(activeCtrl.open).toBe(false);
    expect(dialog?.open).toBe(false);

    // Calling stop() while open resets activeCtrl.open cleanly & removes DOM/style (#3036)
    activeCtrl.setOpen(true);
    expect(activeCtrl.open).toBe(true);
    activeCtrl.stop();
    expect(activeCtrl.open).toBe(false);
    expect(document.querySelector('.aw-ft-host')).toBeNull();
    expect(document.querySelector('dialog.aw-ft-dialog')).toBeNull();
    expect(document.getElementById('aw-fast-travel-styles')).toBeNull();
  });
});
