// ?flags=ui-mobile-layout (task ui-mobile-layout, #382): on a phone (coarse pointer, short
// side under 500 CSS px) the overlay folds its panels behind one Menu button at the top
// right, the survey readout moves to the top centre and hints to the bottom centre, so
// both thumb zones hold only the touch controls. Tablets and laptops are unchanged. The
// overlay reads it through `mobileLayoutUiApi` in `src/integration/mobile-layout-api.ts`.
// On by default with the touch controls and mobile-shell (task mobile-integration, #476);
// `?flags=no-ui-mobile-layout` turns it off.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'ui-mobile-layout',
  defaults: { group: 'core', order: 5 },
  task: 'ui-mobile-layout',
  hub: {
    label: 'Mobile UI Layout',
    milestone: 'm5-survival-inventory',
    description: 'Phone overlay with single Menu button, top readout & clear thumb zones.',
  },
  turnsOn: 'Phone overlay: one Menu button, survey readout top centre, thumb zones clear',
};

export default flag;
