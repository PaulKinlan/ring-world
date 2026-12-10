import type { RingPos, SimToMain, SurveyResult } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { discoverPanels, mountUi, SURVEY_CALLOUTS_DATASET_KEY, type UiApi } from '@arcward/ui';
import { afterEach, describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachSurveyCallouts, type SurveyCalloutsController } from '../survey-callouts/boot.ts';

let activeRoot: HTMLElement | null = null;
let activeUi: { destroy(): void } | null = null;
let activeCtrl: SurveyCalloutsController | null = null;

afterEach(() => {
  activeCtrl?.stop();
  activeCtrl = null;
  activeUi?.destroy();
  activeUi = null;
  activeRoot?.remove();
  activeRoot = null;
  delete document.documentElement.dataset[SURVEY_CALLOUTS_DATASET_KEY];
  document.documentElement.classList.remove('aw-clean');
});

function createHarness(initialPos: RingPos) {
  const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
  const surveyListeners = new Set<(m: Extract<SimToMain, { type: 'survey' }>) => void>();
  const ringListeners = new Set<(next: AppRingUpdate) => void>();

  const sim = {
    on(type: string, cb: (m: never) => void) {
      if (type === 'survey') {
        surveyListeners.add(cb as (m: Extract<SimToMain, { type: 'survey' }>) => void);
        return () =>
          surveyListeners.delete(cb as (m: Extract<SimToMain, { type: 'survey' }>) => void);
      }
      return () => {};
    },
  } as unknown as NonNullable<App['sim']>;

  const app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
    spec,
    sim,
    readLiveView: () => ({ tick: 60, pos: initialPos, look: [0, 0] }),
    readCurrentView: () => ({ pos: initialPos, look: [0, 0], timeS: 10, mode: 'walk' }),
    onRingChange: (cb) => {
      ringListeners.add(cb);
      return () => ringListeners.delete(cb);
    },
  };

  const uiApi: UiApi = {
    presets: [{ id: 'small', name: 'Small' }],
    initial: {
      ring: {
        name: spec.name,
        ringClass: 'small',
        radiusM: spec.radiusM,
        circumferenceM: spec.circumferenceM,
        widthM: spec.widthM,
        dayLengthS: 4486,
        gravityG: spec.gravityG,
      },
      address: {
        ring: spec.name,
        overrides: { ringClass: 'small' },
        flags: ['ui-survey-callouts'],
      },
      dayFraction: 0.5,
      timeScale: 1,
      mode: 'walk',
      survey: null,
    },
    dev: false,
    setTimeScale() {},
    setTimeOfDay() {},
    setMode() {},
    readViewSnapshot(out) {
      out.ts0 = initialPos.ts0;
      out.s = initialPos.s;
      out.u = initialPos.u;
      out.h = initialPos.h;
      out.yaw = 0;
      out.pitch = 0;
      out.fovRad = Math.PI / 3;
      return true;
    },
  };

  return {
    app,
    uiApi,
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

describe('flags/ui-survey-callouts end-to-end (Chromium, #166 Part 2)', () => {
  it('handles async startup order (boot before mountUi), renders projected survey pins, guards KeyI, and clears on ring switch', () => {
    const harness = createHarness({ ts0: 100, s: 0, u: 0, h: 40 });

    // Start boot BEFORE mountUi and emit a survey hit before UI exists (#959 race scenario).
    activeCtrl = attachSurveyCallouts(harness.app);
    harness.emitSurvey({ kind: 'ground', sector: 'tavu-mirel', distanceM: 640, material: 3 });

    activeRoot = document.createElement('div');
    activeRoot.style.cssText = 'position:relative;width:1280px;height:720px';
    document.body.append(activeRoot);
    activeUi = mountUi(activeRoot, harness.uiApi, { panels: discoverPanels() });

    // READY handshake immediately replays the queued survey pin into `.aw-sc-root`.
    const card = activeRoot.querySelector<HTMLElement>('.aw-sc-root .aw-sc-pin:not([hidden])');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('tavu-mirel');

    // KeyI toggles projected callouts off and back on.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI', bubbles: true }));
    expect(activeCtrl.isVisible()).toBe(false);
    expect(activeRoot.querySelectorAll('.aw-sc-pin:not([hidden])').length).toBe(0);

    // KeyI with modifier is ignored.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'KeyI', ctrlKey: true, bubbles: true }),
    );
    expect(activeCtrl.isVisible()).toBe(false);

    // KeyI toggles back on.
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI', bubbles: true }));
    expect(activeCtrl.isVisible()).toBe(true);
    expect(activeRoot.querySelectorAll('.aw-sc-pin:not([hidden])').length).toBe(1);

    // KeyI inside an open <dialog open> is ignored.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyI', bubbles: true }));
      expect(activeCtrl.isVisible()).toBe(true);
    } finally {
      dlg.remove();
    }

    // Ring switch clears callout pins cleanly.
    harness.emitRingChange();
    expect(activeRoot.querySelectorAll('.aw-sc-pin:not([hidden])').length).toBe(0);
  });
});
