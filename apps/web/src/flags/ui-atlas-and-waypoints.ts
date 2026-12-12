// ?flags=ui-atlas-and-waypoints (task ui-atlas-and-waypoints, #473): enables the named
// survey readout with Mark action, projected waypoint markers (up to 16), polite 4-second
// discovery toast, and virtualised Atlas panel (Tab, pad View).
// Best with `?flags=sim-atlas,app-atlas-store,ui-atlas-and-waypoints`.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'ui-atlas-and-waypoints',
  task: 'ui-atlas-and-waypoints',
  hub: {
    label: 'Atlas & Waypoints',
    milestone: 'm5-survival-inventory',
    description: 'Named survey readout + Mark, waypoint markers, discovery toast & atlas.',
  },
  turnsOn: 'Explore HUD: named survey readout + Mark, waypoint markers, discovery toast and atlas',
};

export default flag;
