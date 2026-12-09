import type { RingPos, SimToMain, SurveyResult } from '@arcward/core';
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
import { attachSurveyCallouts } from './boot.ts';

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
});
