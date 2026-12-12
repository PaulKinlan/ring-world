// ?flags=sky-living-artefact-signals (#180): turns on the additive SkyLivingArtefactPass in the
// render worker (deterministic shadow-plate station-keeping thrusters, rim-wall breach venting
// plumes, far-arch transit/telemetry beacons, and artificial dead/dim segment fault wisps on
// weathered, failing, and wrecked rings). Zero GPU/CPU cost when off or on pristine rings.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'sky-living-artefact-signals',
  defaults: { group: 'world-objects', order: 4 },
  task: 'sky-living-artefact-signals',
  hub: {
    label: 'Living-Artefact Signals',
    milestone: 'm3-living-ring',
    description: 'Thrusters, rim vents & fault arcs on weathered, failing & wrecked rings.',
  },
  turnsOn:
    'Living-artefact sky macro-signals on weathered, failing, and wrecked rings (station-keeping thrusters, rim vents, arch beacons, and artificial fault arcs)',
};

export default flag;
