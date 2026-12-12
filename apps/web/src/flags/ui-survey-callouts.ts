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
  hub: {
    label: 'Survey Callouts',
    milestone: 'm5-survival-inventory',
    description: 'Projected world-space survey callout pins on terrain & sky arch (KeyI).',
  },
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
