// Bundled Stage-2 desktop/world-object/living-ring/scenery/bare-launcher render passes (`#6420`).
// Deferred after Frame 1 on desktop (`Stage2BootScheduler`) and never imported when omitted by
// mobile / low-start (`dropOnLowStart: true`) or bare-root-lazy defaults.
import * as archOptics from '../arch-optics/pass.ts';
import * as building from '../building/pass.ts';
import * as cavesLighting from '../caves-lighting/pass.ts';
import * as digging from '../digging/pass.ts';
import * as echoStones from '../echo-stones/pass.ts';
import * as ecology from '../ecology/pass.ts';
import * as fauna from '../fauna/pass.ts';
import * as habitatLights from '../habitat-lights/pass.ts';
import * as heroLandmarks from '../hero-landmarks/pass.ts';
import * as models from '../models/pass.ts';
import * as undergroundCaves from '../underground-caves/pass.ts';
import * as weather from '../weather/pass.ts';
import * as worldMarkings from '../world-markings/pass.ts';
import * as worldScreens from '../world-screens/pass.ts';
import type { PassModule } from './pass-filter.ts';

export const STAGE2_WORLD_PASS_MODULES: Readonly<Record<string, PassModule>> = {
  'arch-optics': archOptics,
  building,
  'caves-lighting': cavesLighting,
  digging,
  'echo-stones': echoStones,
  ecology,
  fauna,
  'habitat-lights': habitatLights,
  'hero-landmarks': heroLandmarks,
  models,
  'underground-caves': undergroundCaves,
  weather,
  'world-markings': worldMarkings,
  'world-screens': worldScreens,
};
