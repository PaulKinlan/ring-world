import { describe, expect, it } from 'vitest';
import {
  cadenceLabel,
  DEFAULT_UI_ECHO_CADENCE,
  DEFAULT_UI_ECHO_TIMBRE,
  ECHO_STONES_ACTION_EVENT,
  ECHO_STONES_DATASET_KEY,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
  formatEchoMotif,
  formatEchoPatinaState,
  isValidUiEchoCadence,
  isValidUiEchoTimbre,
  timbreLabel,
  UI_ECHO_CADENCES,
  UI_ECHO_TIMBRES,
} from './types.ts';

describe('ui/panels/echo-stones types', () => {
  it('exports the exact spec DOM event and dataset constants', () => {
    expect(ECHO_STONES_EVENT).toBe('arcward:echo-stones');
    expect(ECHO_STONES_ACTION_EVENT).toBe('arcward:echo-stones-action');
    expect(ECHO_STONES_READY_EVENT).toBe('arcward:echo-stones-ready');
    expect(ECHO_STONES_DATASET_KEY).toBe('awEchoStonesEnabled');
    expect(UI_ECHO_TIMBRES).toEqual(['crystal', 'brass', 'basalt', 'reed']);
    expect(UI_ECHO_CADENCES).toEqual([
      'beacon',
      'welcome',
      'warning',
      'wonder',
      'farewell',
      'mystery',
    ]);
    expect(DEFAULT_UI_ECHO_TIMBRE).toBe('crystal');
    expect(DEFAULT_UI_ECHO_CADENCE).toBe('beacon');
  });

  it('validates closed timbres and cadences while rejecting arbitrary and prototype-pollution keys', () => {
    for (const timbre of UI_ECHO_TIMBRES) {
      expect(isValidUiEchoTimbre(timbre)).toBe(true);
      expect(timbreLabel(timbre).length).toBeGreaterThan(0);
    }
    for (const cadence of UI_ECHO_CADENCES) {
      expect(isValidUiEchoCadence(cadence)).toBe(true);
      expect(cadenceLabel(cadence).length).toBeGreaterThan(0);
    }

    const badValues: unknown[] = [
      '',
      'voice',
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      null,
      undefined,
      42,
      {},
    ];
    for (const raw of badValues) {
      expect(isValidUiEchoTimbre(raw)).toBe(false);
      expect(isValidUiEchoCadence(raw)).toBe(false);
    }
  });

  it('formats motif and patina labels deterministically', () => {
    expect(formatEchoMotif('crystal', 'beacon')).toBe('Crystal · Beacon');
    expect(formatEchoMotif('reed', 'mystery')).toBe('Reed · Mystery');
    expect(formatEchoPatinaState(0)).toBe('Fresh');
    expect(formatEchoPatinaState(0.5)).toBe('Settled');
    expect(formatEchoPatinaState(0.9)).toBe('Weathered');
    expect(formatEchoPatinaState(Number.NaN)).toBe('Fresh');
  });
});
