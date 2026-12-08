// ?flags=digging (task m2-digging-mesh, #516): enables the smooth edited terrain-volume
// render pass (`DiggingPass`) in the render worker. Zero GPU or upload work runs until
// edited chunks are resident.
import type { FeatureFlag } from '../skeleton/flags.ts';

const flag: FeatureFlag = {
  name: 'digging',
  task: 'm2-digging-mesh',
  turnsOn: 'Smooth Naive Surface Nets render pass for edited terrain-volume chunks',
};

export default flag;
