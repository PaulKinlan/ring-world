// ?flags=caves-lighting (task render-caves-lighting):
// Enables subterranean skylight/starwell shafts, bounce illumination, and torch/suit-lamp point
// lighting in cave interiors inside @arcward/render behind `?flags=caves-lighting`.
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CAVES_LIGHTING_FLAG = 'caves-lighting';

const flag: FeatureFlag = {
  name: CAVES_LIGHTING_FLAG,
  task: 'render-caves-lighting',
  turnsOn:
    'Skylight and starwell shaft illumination, rock bounce, and torch/suit-lamp lighting inside caves',
};

export default flag;
