import { afterEach, describe, expect, it } from 'vitest';
import {
  detectKeyboardPlatform,
  formatModifierKey,
  formatPhysicalKey,
  formatShortcut,
  getCachedKeyboardLayoutMap,
  loadKeyboardLayoutMap,
  primeKeyboardLayoutMap,
  resetKeyboardLayoutMapCacheForTest,
} from './key-labels.ts';

describe('key-labels (#5014)', () => {
  afterEach(() => {
    resetKeyboardLayoutMapCacheForTest();
  });

  it('detects Apple/macOS keyboards via userAgentData, platform, and userAgent', () => {
    expect(detectKeyboardPlatform({ userAgentData: { platform: 'macOS' } })).toBe('mac');
    expect(
      detectKeyboardPlatform({ userAgentData: { platform: 'Windows' }, platform: 'MacIntel' }),
    ).toBe('other');
    expect(detectKeyboardPlatform({ platform: 'MacIntel' })).toBe('mac');
    expect(detectKeyboardPlatform({ platform: 'Linux x86_64' })).toBe('other');
    expect(
      detectKeyboardPlatform({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      }),
    ).toBe('mac');
    expect(detectKeyboardPlatform(null)).toBe('other');
  });

  it('formats modifier keys for macOS (Option / ⌥, Command / ⌘, Control / ⌃) vs PC', () => {
    expect(formatModifierKey('Alt', { platform: 'mac' })).toBe('Option (⌥)');
    expect(formatModifierKey('Alt', { platform: 'mac', style: 'combo' })).toBe('⌥ Option');
    expect(formatModifierKey('Alt', { platform: 'mac', style: 'symbol' })).toBe('⌥');
    expect(formatModifierKey('Meta', { platform: 'mac' })).toBe('Command (⌘)');
    expect(formatModifierKey('Control', { platform: 'mac' })).toBe('Control (⌃)');
    expect(formatModifierKey('Shift', { platform: 'mac' })).toBe('Shift');

    expect(formatModifierKey('Alt', { platform: 'other' })).toBe('Alt');
    expect(formatModifierKey('Control', { platform: 'other' })).toBe('Ctrl');
    expect(formatModifierKey('Meta', { platform: 'other' })).toBe('Super');
  });

  it('formats compound shortcut strings cleanly on macOS and Windows/Linux', () => {
    expect(formatShortcut('Alt+Shift+O', { platform: 'mac' })).toBe('⌥ Option+Shift+O');
    expect(formatShortcut('Shift+Alt+R', { platform: 'mac' })).toBe('Shift+⌥ Option+R');
    expect(formatShortcut('Alt+Shift+D · Alt+Shift+K', { platform: 'mac' })).toBe(
      '⌥ Option+Shift+D · ⌥ Option+Shift+K',
    );
    expect(formatShortcut('1–4 Craft · Alt+Shift+F', { platform: 'mac' })).toBe(
      '1–4 Craft · ⌥ Option+Shift+F',
    );
    expect(formatShortcut('Alt+Shift+=', { platform: 'other' })).toBe('Alt+Shift+=');
    expect(formatShortcut('Ctrl+Shift+P', { platform: 'mac' })).toBe('⌃ Control+Shift+P');
    expect(formatShortcut('Ctrl+Shift+P', { platform: 'other' })).toBe('Ctrl+Shift+P');
  });

  it('maps physical keys through Chrome KeyboardLayoutMap for non-QWERTY layouts (AZERTY/QWERTZ)', async () => {
    const azerty = new Map<string, string>([
      ['KeyW', 'z'],
      ['KeyA', 'q'],
      ['KeyS', 's'],
      ['KeyD', 'd'],
      ['KeyQ', 'a'],
    ]);
    expect(formatPhysicalKey('KeyW', { layoutMap: azerty })).toBe('Z');
    expect(formatPhysicalKey('KeyA', { layoutMap: azerty })).toBe('Q');
    expect(formatPhysicalKey('KeyS', { layoutMap: azerty })).toBe('S');
    expect(formatPhysicalKey('KeyD', { layoutMap: azerty })).toBe('D');
    expect(formatPhysicalKey('Enter', { platform: 'mac' })).toBe('Return');
    expect(formatPhysicalKey('Enter', { platform: 'other' })).toBe('Enter');
    expect(formatPhysicalKey('AltLeft', { platform: 'mac' })).toBe('Option (⌥)');
    expect(formatShortcut('Alt+Shift+Q', { platform: 'mac', layoutMap: azerty })).toBe(
      '⌥ Option+Shift+A',
    );

    const loaded = await loadKeyboardLayoutMap({
      keyboard: { getLayoutMap: async () => azerty },
    });
    expect(loaded?.get('KeyW')).toBe('z');
    expect(getCachedKeyboardLayoutMap()).toBeNull();

    // Failing getLayoutMap degrades silently to null.
    expect(
      await loadKeyboardLayoutMap({
        keyboard: {
          getLayoutMap: async () => {
            throw new Error('NotAllowedError');
          },
        },
      }),
    ).toBeNull();

    let notified = false;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const cancel = primeKeyboardLayoutMap(
      (map) => {
        notified = map.get('KeyW') === 'z';
        resolveReady();
      },
      { keyboard: { getLayoutMap: async () => azerty } },
    );
    await ready;
    expect(notified).toBe(true);
    cancel();
  });
});
