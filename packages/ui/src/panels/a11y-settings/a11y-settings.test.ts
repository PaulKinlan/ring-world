import { describe, expect, it } from 'vitest';
import { A11Y_SETTINGS_CSS } from './panel.ts';
import {
  A11Y_SETTINGS_STORAGE_KEY,
  A11Y_UI_SCALE_MAX,
  A11Y_UI_SCALE_MIN,
  applyA11yPreferencesToHost,
  clampA11yScale,
  clampCaptionScale,
  clampGain,
  DEFAULT_A11Y_PREFERENCES,
  loadA11yPreferences,
  MAX_A11Y_STORAGE_BYTES,
  normalizeA11yPreferences,
  normalizeA11ySettingsDetail,
  saveA11yPreferences,
  surveyAimAssistDeg,
} from './types.ts';

describe('ui/panels/a11y-settings pure helpers', () => {
  it('clamps UI scale, caption scale, and channel gains strictly within safe bounds', () => {
    expect(clampA11yScale(0.2)).toBe(A11Y_UI_SCALE_MIN);
    expect(clampA11yScale(4.0)).toBe(A11Y_UI_SCALE_MAX);
    expect(clampA11yScale(Number.NaN)).toBe(1);
    expect(clampCaptionScale(0.5)).toBe(0.85);
    expect(clampCaptionScale(3.0)).toBe(1.75);
    expect(clampGain(-0.5)).toBe(0);
    expect(clampGain(2)).toBe(1);
    expect(clampGain(0.65)).toBeCloseTo(0.65, 5);
  });

  it('normalizes, loads, and persists preferences while tolerating throwing storage', () => {
    const clean = normalizeA11yPreferences({
      uiScale: 1.4,
      highContrast: true,
      reducedMotion: true,
      softenFlashes: true,
      captionScale: 1.5,
      monoAudio: true,
      ambienceGain: 0.7,
      effectsGain: 1.2,
      uiGain: 0.4,
    });
    expect(clean).toEqual({
      uiScale: 1.4,
      highContrast: true,
      reducedMotion: true,
      softenFlashes: true,
      captionScale: 1.5,
      monoAudio: true,
      ambienceGain: 0.7,
      effectsGain: 1,
      uiGain: 0.4,
      holdToToggleInput: false,
      surveyAimAssist: 'off',
      oneHandedPreset: 'standard',
    });

    const store = new Map<string, string>();
    const okStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    saveA11yPreferences(okStorage, clean);
    expect(store.get(A11Y_SETTINGS_STORAGE_KEY)).toBeTruthy();
    expect(loadA11yPreferences(okStorage)).toEqual(clean);

    const throwingStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(() => saveA11yPreferences(throwingStorage, clean)).not.toThrow();
    expect(loadA11yPreferences(throwingStorage)).toEqual(DEFAULT_A11Y_PREFERENCES);
  });

  it('normalizes motor & input controls cleanly, falls back on invalid enums, and maps aim-assist snap degrees', () => {
    expect(surveyAimAssistDeg('off')).toBe(0);
    expect(surveyAimAssistDeg('gentle')).toBe(4);
    expect(surveyAimAssistDeg('wide')).toBe(9);
    expect(surveyAimAssistDeg(undefined)).toBe(0);

    const motor = normalizeA11yPreferences({
      holdToToggleInput: true,
      surveyAimAssist: 'wide',
      oneHandedPreset: 'left-hand',
    });
    expect(motor.holdToToggleInput).toBe(true);
    expect(motor.surveyAimAssist).toBe('wide');
    expect(motor.oneHandedPreset).toBe('left-hand');

    const bad = normalizeA11yPreferences({
      holdToToggleInput: 'yes',
      surveyAimAssist: 'extreme',
      oneHandedPreset: 'foot-pedal',
    });
    expect(bad.holdToToggleInput).toBe(false);
    expect(bad.surveyAimAssist).toBe('off');
    expect(bad.oneHandedPreset).toBe('standard');
  });

  it('applies CSS custom properties and data attributes onto .aw-ui root cleanly', () => {
    const props = new Map<string, string>();
    const attrs = new Map<string, string>();
    const fakeHost = {
      style: {
        setProperty: (k: string, v: string) => props.set(k, v),
        removeProperty: (k: string) => {
          props.delete(k);
        },
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => {
        attrs.delete(k);
      },
    } as unknown as HTMLElement;

    applyA11yPreferencesToHost(fakeHost, {
      ...DEFAULT_A11Y_PREFERENCES,
      uiScale: 1.5,
      highContrast: true,
      reducedMotion: true,
      captionScale: 1.25,
      holdToToggleInput: true,
      surveyAimAssist: 'gentle',
      oneHandedPreset: 'right-hand',
    });
    expect(props.get('--aw-scale')).toBe('1.50');
    expect(props.get('--aw-caption-scale')).toBe('1.25');
    expect(props.get('--aw-bg-alpha')).toBe('0.96');
    expect(attrs.get('data-aw-hc')).toBe('true');
    expect(attrs.get('data-aw-reduced-motion')).toBe('true');
    expect(attrs.get('data-aw-hold-toggle')).toBe('true');
    expect(attrs.get('data-aw-survey-assist')).toBe('gentle');
    expect(attrs.get('data-aw-one-handed')).toBe('right-hand');

    applyA11yPreferencesToHost(fakeHost, DEFAULT_A11Y_PREFERENCES);
    expect(props.get('--aw-scale')).toBe('1.00');
    expect(props.has('--aw-bg-alpha')).toBe(false);
    expect(attrs.has('data-aw-hc')).toBe(false);
    expect(attrs.has('data-aw-reduced-motion')).toBe(false);
    expect(attrs.has('data-aw-hold-toggle')).toBe(false);
    expect(attrs.has('data-aw-survey-assist')).toBe(false);
    expect(attrs.has('data-aw-one-handed')).toBe(false);
  });

  it('ships focus-visible, Clean View, #3053/#3088 HUD-yield & forced-colors hover/pressed specificity CSS', () => {
    expect(A11Y_SETTINGS_CSS).not.toContain('!important');
    expect(A11Y_SETTINGS_CSS).toContain('body.aw-clean .aw-panel.aw-p-a11y-settings');
    expect(A11Y_SETTINGS_CSS).toContain('.aw-a11y-range:focus-visible');
    expect(A11Y_SETTINGS_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-a11y-dialog',
    );
    const fcBlock = A11Y_SETTINGS_CSS.slice(
      A11Y_SETTINGS_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('.aw-ui button.aw-a11y-open:hover:not(:disabled)');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-a11y-preset[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('button.aw-a11y-open:focus-visible');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('blocks arrays, prototype-inherited prefs, -0 gains, oversized storage & ships 5th Clean View + 100dvw clamp', () => {
    expect(Object.is(clampGain(-0), 0)).toBe(true);
    expect(clampA11yScale('1.5' as unknown as number)).toBe(1);
    expect(normalizeA11yPreferences([])).toEqual(DEFAULT_A11Y_PREFERENCES);
    expect(normalizeA11ySettingsDetail([])).toBeNull();

    const protoPrefs = Object.create({
      uiScale: 2,
      highContrast: true,
      reducedMotion: true,
      monoAudio: true,
      surveyAimAssist: 'wide',
      oneHandedPreset: 'left-hand',
    });
    expect(normalizeA11yPreferences(protoPrefs)).toEqual(DEFAULT_A11Y_PREFERENCES);

    const protoDetail = Object.create({
      active: true,
      openDialog: true,
      preferences: { highContrast: true },
    });
    expect(normalizeA11ySettingsDetail(protoDetail)).toEqual({
      active: false,
      openDialog: undefined,
      preferences: undefined,
    });
    expect(
      normalizeA11ySettingsDetail({ active: true, preferences: [] })?.preferences,
    ).toBeUndefined();

    const oversizedStorage: Pick<Storage, 'getItem'> = {
      getItem: () =>
        JSON.stringify({ highContrast: true, pad: 'x'.repeat(MAX_A11Y_STORAGE_BYTES) }),
    };
    expect(loadA11yPreferences(oversizedStorage)).toEqual(DEFAULT_A11Y_PREFERENCES);

    expect(A11Y_SETTINGS_CSS).toContain('.aw-clean .aw-panel.aw-p-a11y-settings');
    expect(A11Y_SETTINGS_CSS).toContain('width: min(35rem, calc(100dvw - 2rem));');
  });
});
