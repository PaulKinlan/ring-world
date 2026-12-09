import type { RingPos, SimToMain, SurveyResult, ViewState } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  MAX_SURVEY_CALLOUTS,
  SURVEY_CALLOUTS_DATASET_KEY,
  SURVEY_CALLOUTS_EVENT,
  SURVEY_CALLOUTS_READY_EVENT,
  type SurveyCalloutsDetail,
} from '@arcward/ui';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachSurveyCallouts, shouldIgnoreSurveyCalloutsHotkey } from './boot.ts';

function createFakeDom() {
  const docTarget = new EventTarget();
  const winTarget = new EventTarget();
  const dataset: Record<string, string | undefined> = {};
  const received: SurveyCalloutsDetail[] = [];
  docTarget.addEventListener(SURVEY_CALLOUTS_EVENT, (ev) => {
    received.push((ev as CustomEvent<SurveyCalloutsDetail>).detail);
  });

  const doc = {
    activeElement: null,
    documentElement: {
      dataset,
      classList: { contains: () => false },
    },
    querySelector: () => null,
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
    dispatchEvent: docTarget.dispatchEvent.bind(docTarget),
  } as unknown as Document;

  const win = {
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    dispatchEvent: winTarget.dispatchEvent.bind(winTarget),
  } as unknown as Window;

  return { doc, win, dataset, received };
}

function createFakeApp(pos: RingPos) {
  const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
  const surveyListeners = new Set<(m: Extract<SimToMain, { type: 'survey' }>) => void>();
  const atlasListeners = new Set<(m: Extract<SimToMain, { type: 'atlas' }>) => void>();
  const ringListeners = new Set<(next: AppRingUpdate) => void>();

  const sim = {
    on(type: string, cb: (m: never) => void) {
      if (type === 'survey') {
        surveyListeners.add(cb as (m: Extract<SimToMain, { type: 'survey' }>) => void);
        return () =>
          surveyListeners.delete(cb as (m: Extract<SimToMain, { type: 'survey' }>) => void);
      }
      if (type === 'atlas') {
        atlasListeners.add(cb as (m: Extract<SimToMain, { type: 'atlas' }>) => void);
        return () =>
          atlasListeners.delete(cb as (m: Extract<SimToMain, { type: 'atlas' }>) => void);
      }
      return () => {};
    },
  } as unknown as NonNullable<App['sim']>;

  const app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
    spec,
    sim,
    readLiveView: () => ({ tick: 10, pos, look: [0, 0] }),
    readCurrentView: () => ({ pos, look: [0, 0], timeS: 10, mode: 'walk' }),
    onRingChange: (cb) => {
      ringListeners.add(cb);
      return () => ringListeners.delete(cb);
    },
  };

  return {
    app,
    spec,
    emitSurvey(result: SurveyResult) {
      for (const cb of surveyListeners) cb({ v: 1, type: 'survey', ...result });
    },
    emitRingChange() {
      const nextSpec = ringSpecFromName('cinder-reach', { ringClass: 'bishop' }).spec;
      for (const cb of ringListeners) {
        cb({
          spec: nextSpec,
          address: { ring: nextSpec.name, overrides: { ringClass: 'bishop' }, flags: [] },
          spawn: { ts0: 0, s: 0, u: 0, h: 10 },
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
          fromClass: 'small',
          toClass: 'bishop',
          keepView: false,
        });
      }
    },
  };
}

describe('survey-callouts/boot (#166 Part 2)', () => {
  it('tracks up to 3 deduplicated non-sky survey pins, replays on READY, clears on ring switch, and cleans up on stop', () => {
    const { doc, win, dataset, received } = createFakeDom();
    const harness = createFakeApp({ ts0: 10, s: 0, u: 0, h: 20 });
    const ctrl = attachSurveyCallouts(harness.app, { doc, win });

    expect(dataset[SURVEY_CALLOUTS_DATASET_KEY]).toBe('1');
    expect(ctrl.isVisible()).toBe(true);

    // Sky hits are ignored cleanly.
    harness.emitSurvey({ kind: 'sky' });
    expect(ctrl.getPins()).toHaveLength(0);

    // Emit 4 distinct ground/arch survey hits -> capped at MAX_SURVEY_CALLOUTS = 3, newest is primary.
    harness.emitSurvey({ kind: 'ground', sector: 'sec-a', distanceM: 200, material: 3 });
    harness.emitSurvey({ kind: 'ground', sector: 'sec-b', distanceM: 800, material: 2 });
    harness.emitSurvey({ kind: 'ground', sector: 'sec-c', distanceM: 1_500, material: 1 });
    harness.emitSurvey({ kind: 'arch', sector: 'sec-d', distanceM: 4_000_000 });

    const pins = ctrl.getPins();
    expect(pins).toHaveLength(MAX_SURVEY_CALLOUTS);
    expect(pins[0]?.title).toBe('sec-d');
    expect(pins[0]?.isPrimary).toBe(true);
    expect(pins[0]?.isArch).toBe(true);
    expect(pins[1]?.isPrimary).toBe(false);
    expect(pins[1]?.scaleHint).toBeNull();

    // Late-mounting UI dispatching READY triggers an immediate replay of active pins.
    const beforeCount = received.length;
    doc.dispatchEvent(new CustomEvent(SURVEY_CALLOUTS_READY_EVENT));
    expect(received.length).toBe(beforeCount + 1);
    expect(received[received.length - 1]?.pins).toHaveLength(MAX_SURVEY_CALLOUTS);

    // Ring switch clears pins cleanly.
    harness.emitRingChange();
    expect(ctrl.getPins()).toHaveLength(0);

    // Stop clears dataset key and dispatches disabled payload.
    ctrl.stop();
    expect(dataset[SURVEY_CALLOUTS_DATASET_KEY]).toBeUndefined();
    expect(received[received.length - 1]?.enabled).toBe(false);
  });

  it('guards nullish/non-finite pose & spec, malformed atlas/ring events, hotkey nulls, and isolated stop() throws', () => {
    expect(
      shouldIgnoreSurveyCalloutsHotkey(
        null as unknown as KeyboardEvent,
        null as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSurveyCalloutsHotkey(
        { code: 'KeyI', repeat: false, defaultPrevented: false } as unknown as KeyboardEvent,
        {} as unknown as Document,
      ),
    ).toBe(false);

    const { doc, win, dataset, received } = createFakeDom();
    const spec = ringSpecFromName('guard-ring', { ringClass: 'small' }).spec;
    let surveyCb: ((m: Extract<SimToMain, { type: 'survey' }>) => void) | undefined;
    let atlasCb: ((m: Extract<SimToMain, { type: 'atlas' }>) => void) | undefined;
    let ringCb: ((next: AppRingUpdate) => void) | undefined;
    let ringDisposed = false;
    let currentPos: RingPos | null = { ts0: Number.NaN, s: 0, u: 0, h: 10 };

    const app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
      spec,
      sim: {
        on(type: string, cb: (m: never) => void) {
          if (type === 'survey') {
            surveyCb = cb as typeof surveyCb;
            return () => {
              throw new Error('offSurvey failed');
            };
          }
          if (type === 'atlas') {
            atlasCb = cb as typeof atlasCb;
            return () => {
              throw new Error('offAtlas failed');
            };
          }
          return () => {};
        },
      } as unknown as NonNullable<App['sim']>,
      readLiveView: () =>
        currentPos
          ? ({ tick: 1, pos: currentPos, look: [0, 0] } as ReturnType<App['readLiveView']>)
          : null,
      readCurrentView: () => null,
      onRingChange: (cb) => {
        ringCb = cb;
        return () => {
          ringDisposed = true;
        };
      },
    };

    const ctrl = attachSurveyCallouts(app, { doc, win });

    // readView returns false cleanly on NaN pos or null out.
    const latestReadView = received[received.length - 1]?.readView;
    expect(latestReadView).toBeTruthy();
    const out = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 0,
      yaw: 0,
      pitch: 0,
      fovRad: 1,
      timeS: 0,
    } as unknown as ViewState;
    expect(latestReadView?.(out)).toBe(false);
    expect(latestReadView?.(null as unknown as ViewState)).toBe(false);

    // Malformed atlas message and survey with non-finite pose do not throw or add NaN pins.
    expect(() =>
      atlasCb?.({ v: 1, type: 'atlas', snapshot: null } as unknown as Extract<
        SimToMain,
        { type: 'atlas' }
      >),
    ).not.toThrow();
    expect(() =>
      surveyCb?.({
        v: 1,
        type: 'survey',
        kind: 'ground',
        sector: 's',
        distanceM: 100,
        material: 1,
      }),
    ).not.toThrow();
    expect(ctrl.getPins()).toHaveLength(0);

    // Degenerate spec on ring change is ignored without crashing, and null ring update is ignored.
    expect(() => ringCb?.(null as unknown as AppRingUpdate)).not.toThrow();
    currentPos = { ts0: 5, s: 0, u: 0, h: 10 };
    ringCb?.({
      spec: { ...spec, circumferenceM: 0, radiusM: 0 },
      address: { ring: spec.name, overrides: {}, flags: [] },
      spawn: { ts0: 0, s: 0, u: 0, h: 10 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
      fromClass: 'small',
      toClass: 'small',
      keepView: false,
    });
    surveyCb?.({
      v: 1,
      type: 'survey',
      kind: 'ground',
      sector: 'bad',
      distanceM: 100,
      material: 1,
    });
    expect(ctrl.getPins()).toHaveLength(0);

    // Throwing offSurvey / offAtlas in stop() still runs offRing, deletes dataset key, and dispatches disabled.
    expect(() => ctrl.stop()).not.toThrow();
    expect(ringDisposed).toBe(true);
    expect(dataset[SURVEY_CALLOUTS_DATASET_KEY]).toBeUndefined();
    expect(received[received.length - 1]?.enabled).toBe(false);
  });

  it('guards isComposing, composedPath, aria-modal, and throwing doc/readLiveView callers', () => {
    const { doc, win } = createFakeDom();
    expect(
      shouldIgnoreSurveyCalloutsHotkey({ isComposing: true } as unknown as KeyboardEvent, doc),
    ).toBe(true);
    expect(
      shouldIgnoreSurveyCalloutsHotkey(
        {
          composedPath: () => [{ tagName: 'INPUT', type: 'text', isContentEditable: false }],
        } as unknown as KeyboardEvent,
        doc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSurveyCalloutsHotkey(
        {} as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: (sel: string) =>
            sel.includes('[aria-modal="true"]:not([hidden])') ? ({} as Element) : null,
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSurveyCalloutsHotkey(
        {} as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: () => {
            throw new Error('querySelector boom');
          },
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(false);

    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    let surveyCb: ((msg: Extract<SimToMain, { type: 'survey' }>) => void) | undefined;
    const throwingApp = {
      spec,
      sim: {
        on: (ev: string, cb: (msg: never) => void) => {
          if (ev === 'survey') surveyCb = cb as typeof surveyCb;
          return () => {};
        },
      } as unknown as NonNullable<App['sim']>,
      readLiveView: () => {
        throw new Error('live view boom');
      },
      readCurrentView: () => {
        throw new Error('current view boom');
      },
    };
    const ctrl = attachSurveyCallouts(throwingApp, { doc, win });
    expect(() =>
      surveyCb?.({
        v: 1,
        type: 'survey',
        kind: 'ground',
        sector: 's',
        distanceM: 50,
        material: 1,
      }),
    ).not.toThrow();
    ctrl.stop();
  });
});
