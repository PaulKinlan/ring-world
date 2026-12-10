import { describe, expect, it } from 'vitest';
import { ECHO_STONES_CSS } from './panel.ts';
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
  formatUiCairnPhrase,
  isValidUiEchoCadence,
  isValidUiEchoTimbre,
  normalizeEchoStonesPanelDetail,
  normalizeUiEchoStoneItem,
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

  it('passes valid finite echo-stones payloads through unchanged', () => {
    const stone = {
      id: 'echo-1',
      pos: { ts0: 3, s: 12.5, u: -4, h: 2 },
      timbre: 'brass',
      cadence: 'wonder',
      phrase: { direction: 'spinward', subject: 'water', distance: '40m', glyph: 'wave' },
      label: 'Spinward · Fresh water · 40 m · [Wave]',
      patina: 0.4,
      distanceM: 18,
      direction: 'left',
      author: 'local',
    } as const;
    expect(normalizeUiEchoStoneItem(stone)).toEqual(stone);
    const playback = {
      stoneId: 'echo-1',
      active: true,
      progress: 0.5,
      timbre: 'brass',
      cadence: 'wonder',
      label: 'Spinward',
      direction: 'right',
      patina: 0.2,
    } as const;
    const readView = () => true;
    const detail = normalizeEchoStonesPanelDetail({
      active: true,
      openComposerNonce: 3,
      stones: [stone],
      nearest: stone,
      totalCount: 4,
      maxCount: 24,
      playbackPolicy: 'auto',
      playback,
      statusMessage: { kind: 'info', text: 'Placed', nonce: 7 },
      readView,
    });
    expect(detail).toEqual({
      active: true,
      openComposerNonce: 3,
      stones: [stone],
      nearest: stone,
      totalCount: 4,
      maxCount: 24,
      playbackPolicy: 'auto',
      playback,
      statusMessage: { kind: 'info', text: 'Placed', nonce: 7 },
      readView,
    });
    // Partial snapshots keep optional keys absent so the panel retains prior state.
    expect(normalizeEchoStonesPanelDetail({ active: true })).toEqual({ active: true });
    expect(
      normalizeEchoStonesPanelDetail({ active: false, nearest: null, playback: null }),
    ).toEqual({ active: false, nearest: null, playback: null });
  });

  it('rejects arrays, prototype keys, NaN/Infinity, and -0 in echo-stones payloads and formatters', () => {
    expect(normalizeEchoStonesPanelDetail(null)).toBeNull();
    expect(normalizeEchoStonesPanelDetail(undefined)).toBeNull();
    expect(normalizeEchoStonesPanelDetail([])).toBeNull();
    expect(normalizeEchoStonesPanelDetail('active')).toBeNull();
    expect(normalizeEchoStonesPanelDetail(Object.create({ active: true }))).toEqual({
      active: false,
    });
    expect(normalizeUiEchoStoneItem([])).toBeNull();
    expect(normalizeUiEchoStoneItem({ id: 'x', pos: [] })).toBeNull();
    expect(
      normalizeUiEchoStoneItem({ id: 'x', pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } }),
    ).toBeNull();
    expect(
      normalizeUiEchoStoneItem(Object.create({ id: 'x', pos: { ts0: 0, s: 0, u: 0, h: 0 } })),
    ).toBeNull();

    const weird = normalizeEchoStonesPanelDetail({
      active: true,
      openComposerNonce: Number.NaN,
      totalCount: Number.POSITIVE_INFINITY,
      maxCount: -0,
      playbackPolicy: '__proto__',
      stones: [
        [],
        null,
        { id: '', pos: { ts0: 0, s: 0, u: 0, h: 0 } },
        {
          id: 'w',
          pos: { ts0: -0, s: 1, u: 2, h: 3 },
          timbre: 'toString',
          cadence: '__proto__',
          phrase: { direction: 'constructor', subject: 'water', distance: '40m', glyph: 'wave' },
          label: 42,
          patina: Number.NaN,
          distanceM: -0,
          direction: 'hasOwnProperty',
          author: {},
        },
      ],
      nearest: { id: 'n', pos: { ts0: 0, s: 0, u: 0, h: 0 }, distanceM: Number.POSITIVE_INFINITY },
      playback: {
        stoneId: 7,
        active: 'yes',
        progress: Number.NaN,
        timbre: 'constructor',
        cadence: 'valueOf',
        label: null,
        direction: 'up',
        patina: Number.NEGATIVE_INFINITY,
      },
      statusMessage: { kind: '__proto__', text: 'x' },
      readView: 'not-a-function',
    });
    expect(weird).not.toBeNull();
    expect(weird?.openComposerNonce).toBeUndefined();
    expect(weird?.totalCount).toBeUndefined();
    expect(Object.is(weird?.maxCount, 0)).toBe(true);
    expect(weird?.playbackPolicy).toBeUndefined();
    expect(weird?.statusMessage).toBeUndefined();
    expect(weird?.readView).toBeUndefined();
    expect(weird?.stones).toHaveLength(1);
    const w = weird?.stones?.[0];
    expect(w?.timbre).toBe(DEFAULT_UI_ECHO_TIMBRE);
    expect(w?.cadence).toBe(DEFAULT_UI_ECHO_CADENCE);
    expect(w?.phrase.direction).toBe('here');
    expect(w?.label).toBe(w ? formatUiCairnPhrase(w.phrase) : '');
    expect(w?.patina).toBe(0);
    expect(Object.is(w?.distanceM, 0)).toBe(true);
    expect(Object.is(w?.pos.ts0, 0)).toBe(true);
    expect(w?.direction).toBe('center');
    expect(w?.author).toBe('');
    expect(Number.isNaN(weird?.nearest?.distanceM)).toBe(true);
    expect(weird?.playback).toEqual({
      stoneId: null,
      active: false,
      progress: 0,
      timbre: null,
      cadence: null,
      label: '',
      direction: 'center',
      patina: 0,
    });

    // Direct formatters survive null / NaN / prototype keys without rendering "NaN" or "-0".
    expect(formatEchoPatinaState(null as unknown as number)).toBe('Fresh');
    expect(formatEchoPatinaState(-0)).toBe('Fresh');
    expect(formatEchoMotif(null as never, undefined as never)).toBe('Crystal · Beacon');
    expect(formatEchoMotif('toString' as never, '__proto__' as never)).toBe('Crystal · Beacon');
    expect(timbreLabel('constructor' as never)).toBe('Crystal');
    expect(cadenceLabel(null as never)).toBe('Beacon');
  });

  it('ships zero-!important Clean View, #3053/#3088 HUD-yield & complete forced-colors ButtonFace CSS', () => {
    expect(ECHO_STONES_CSS).not.toContain('!important');
    expect(ECHO_STONES_CSS).toContain('body.aw-clean .aw-p-echo-stones');
    expect(ECHO_STONES_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-echo-markers-layer');
    expect(ECHO_STONES_CSS).toContain('.aw-clean .aw-p-echo-stones');
    expect(ECHO_STONES_CSS).toContain('.aw-clean .aw-echo-markers-layer');
    expect(ECHO_STONES_CSS).toContain('.aw-panel.aw-p-echo-stones[hidden]');
    expect(ECHO_STONES_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-echo-dialog',
    );
    const fcBlock = ECHO_STONES_CSS.slice(
      ECHO_STONES_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('button.aw-echo-marker');
    expect(fcBlock).toContain('button.aw-echo-open-btn');
    expect(fcBlock).toContain('background: ButtonFace;');
    expect(fcBlock).toContain('.aw-echo-field select');
    expect(fcBlock).toContain('background: Field;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('caps oversized echo-stone arrays and strips C0/DEL/C1 control characters from text fields', () => {
    const ctrl = `${String.fromCharCode(0x00)}Stone${String.fromCharCode(0x7f, 0x85)}One\n`;
    const detail = normalizeEchoStonesPanelDetail({
      active: true,
      stones: Array.from({ length: 270 }, (_, i) => ({
        id: `${String.fromCharCode(0x07)}e-${i}`,
        pos: { ts0: 0, s: i, u: 0, h: 0 },
        label: ctrl,
        author: ctrl,
      })),
      playback: { stoneId: ctrl, active: true, label: ctrl },
      statusMessage: { kind: 'info', text: ctrl },
    });
    expect(detail?.stones).toHaveLength(256);
    expect(detail?.stones?.[0]?.id).toBe('e-0');
    expect(detail?.stones?.[0]?.label).toBe('StoneOne');
    expect(detail?.playback?.stoneId).toBe('StoneOne');
    expect(detail?.playback?.label).toBe('StoneOne');
    expect(detail?.statusMessage?.text).toBe('StoneOne');
  });
});
