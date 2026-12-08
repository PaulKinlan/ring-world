// ?flags=survey-pointer: mounts the survey-readout panel and routes sim's `survey` answers
// into it so pressing E (or gamepad X) shows the surveyed sector, surface and distance.
import type { RingClass, SurveyResult } from '@arcward/core';
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'survey-pointer',
  task: 'survey-pointer',
  turnsOn: 'survey pointer readout panel fed by sim survey messages',
  apply(app) {
    const sim = app.sim;
    const spec = app.spec;
    if (!sim || !spec) return;
    // The full overlay flag already mounts `survey-readout` and routes sim `survey`
    // messages into it; mounting a second `.aw-ui` host here overlaps Share and duplicates
    // the readout panel (issue #228).
    if (app.flags.includes('ui-onboarding-and-privacy')) return;

    let stopped = false;
    let host: HTMLDivElement | null = null;
    let destroyUi: (() => void) | undefined;
    let pushSurvey: ((s: SurveyResult) => void) | undefined;
    let pending: SurveyResult | null = null;

    // Subscribe right away so no survey press is lost while @arcward/ui loads dynamically.
    const off = sim.on('survey', (msg) => {
      if (stopped) return;
      const result: SurveyResult = {
        kind: msg.kind,
        ...(msg.sector !== undefined ? { sector: msg.sector } : {}),
        ...(msg.material !== undefined ? { material: msg.material } : {}),
        ...(msg.distanceM !== undefined ? { distanceM: msg.distanceM } : {}),
      };
      if (pushSurvey) pushSurvey(result);
      else pending = result;
    });

    void import('@arcward/ui').then(({ discoverPanels, mountUi }) => {
      if (stopped) return;
      const panel = discoverPanels().find((p) => p.id === 'survey-readout');
      if (!panel) return;
      host = document.createElement('div');
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:20';
      document.body.append(host);
      const ui = mountUi(
        host,
        {
          presets: [{ id: spec.ringClass as RingClass, name: spec.ringClass }],
          initial: {
            ring: {
              name: spec.name,
              ringClass: spec.ringClass,
              radiusM: spec.radiusM,
              widthM: spec.widthM,
              dayLengthS: spec.rotationS,
              gravityG: spec.gravityG,
            },
            address: app.address,
            dayFraction: 0.5,
            timeScale: 1,
            mode: 'walk',
            survey: pending,
          },
          dev: false,
          setTimeScale: () => {},
          setTimeOfDay: () => {},
          setMode: () => {},
        },
        { panels: [panel] },
      );
      destroyUi = () => ui.destroy();
      pushSurvey = (s) => ui.update({ survey: s });
      pending = null;
    });

    return () => {
      stopped = true;
      off();
      destroyUi?.();
      host?.remove();
    };
  },
};

export default flag;
