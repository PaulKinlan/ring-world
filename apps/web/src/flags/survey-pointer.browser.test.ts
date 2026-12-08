import { PROTOCOL_VERSION, type SimToMain } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import surveyFlag from './survey-pointer.ts';

type SurveyMsg = Extract<SimToMain, { type: 'survey' }>;

function fakeApp(flags: readonly string[]): {
  app: App;
  emitSurvey: (msg: SurveyMsg) => void;
  listenerCount: () => number;
} {
  const { spec } = ringSpecFromName('amber-hollow', {});
  const listeners: Array<(m: SurveyMsg) => void> = [];
  const sim = {
    on(type: string, fn: (m: SurveyMsg) => void) {
      if (type === 'survey') listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };
  const app = {
    spec,
    flags,
    address: { ring: 'amber-hollow', overrides: {}, flags: [...flags] },
    sim,
  } as unknown as App;
  return {
    app,
    emitSurvey: (m) => {
      for (const fn of [...listeners]) fn(m);
    },
    listenerCount: () => listeners.length,
  };
}

async function waitFor(pred: () => boolean, ms = 5000): Promise<void> {
  const end = performance.now() + ms;
  while (!pred()) {
    if (performance.now() > end) throw new Error('timed out waiting for overlay mount');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  document.body.replaceChildren();
});

describe('survey-pointer feature flag (#228)', () => {
  it('skips mounting a duplicate .aw-ui overlay when ui-onboarding-and-privacy is active', async () => {
    const { app, listenerCount } = fakeApp(['survey-pointer', 'ui-onboarding-and-privacy']);
    const stop = surveyFlag.apply?.(app);
    expect(stop).toBeUndefined();
    expect(listenerCount()).toBe(0);
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelectorAll('.aw-ui').length).toBe(0);
  });

  it('mounts the standalone survey-readout overlay when ui-onboarding-and-privacy is absent', async () => {
    const { app, emitSurvey, listenerCount } = fakeApp(['survey-pointer']);
    const stop = surveyFlag.apply?.(app);
    expect(typeof stop).toBe('function');
    if (stop) cleanups.push(stop);
    expect(listenerCount()).toBe(1);

    emitSurvey({
      v: PROTOCOL_VERSION,
      type: 'survey',
      kind: 'ground',
      sector: 'basnen-bi',
      material: 3,
      distanceM: 4.77,
    });
    await waitFor(() => document.querySelectorAll('[data-panel="survey-readout"]').length === 1);
    const panel = document.querySelector('[data-panel="survey-readout"]') as HTMLElement;
    expect(document.querySelectorAll('.aw-ui').length).toBe(1);
    expect(panel.textContent).toContain('basnen-bi');
    expect(panel.textContent).toContain('4.77 m');
  });
});
