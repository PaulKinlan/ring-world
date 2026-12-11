// ?flags=ui-survey-callouts (task ui-survey-callouts, #166 Part 2):
// Enables diegetic HTML-in-canvas / projected world-space survey callout pins anchored onto
// surveyed terrain, rim walls, and the overhead arch (`KeyI` toggles visibility).
// Dynamically imports boot logic so default pages add 0 bytes and 0 ms CPU.
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SurveyCalloutsController } from '../survey-callouts/boot.ts';

export const SURVEY_CALLOUTS_FLAG = 'ui-survey-callouts';

const flag: FeatureFlag = {
  name: SURVEY_CALLOUTS_FLAG,
  task: 'ui-survey-callouts',
  // Approved M2 extra (decision 2026-12-09-extra-m2-features-kept); on by default since 2026-12-11 (decision
  // 2026-12-11-flags-on-as-much-as-possible). `?flags=no-ui-survey-callouts` switches it off.
  defaultEnabled: true,
  turnsOn:
    'Diegetic HTML-in-canvas / projected world-space survey callout pins on ground and arch (KeyI)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: SurveyCalloutsController | undefined;

    void import('../survey-callouts/boot.ts').then(
      ({ attachSurveyCallouts }) => {
        if (stopped) return;
        controller = attachSurveyCallouts(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
