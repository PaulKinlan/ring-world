// Bundled default-on bare `/` render passes loaded via ONE dynamic import by `passes-lazy.ts`
// (`#5607`), collapsing 36 staggered per-pass HTTP fetches (and their ~30 helper chunks) into a
// single chunk while keeping all ~126 opt-in and demoted scenery passes split on demand.
import * as ambient from '../ambient/pass.ts';
import * as archOptics from '../arch-optics/pass.ts';
import * as atmoHifiApply from '../atmo-hifi-apply/pass.ts';
import * as atmosphereHifi from '../atmosphere-hifi/pass.ts';
import * as building from '../building/pass.ts';
import * as cavesLighting from '../caves-lighting/pass.ts';
import * as clouds from '../clouds/pass.ts';
import * as contactShadows from '../contact-shadows/pass.ts';
import * as craft from '../craft/pass.ts';
import * as digging from '../digging/pass.ts';
import * as echoStones from '../echo-stones/pass.ts';
import * as ecology from '../ecology/pass.ts';
import * as fauna from '../fauna/pass.ts';
import * as groundcover from '../groundcover/pass.ts';
import * as habitatLights from '../habitat-lights/pass.ts';
import * as heroLandmarks from '../hero-landmarks/pass.ts';
import * as hifiSky from '../hifi-sky/pass.ts';
import * as horizonSkirt from '../horizon-skirt/pass.ts';
import * as microLife from '../micro-life/pass.ts';
import * as models from '../models/pass.ts';
import * as post from '../post/pass.ts';
import * as prepass from '../prepass/pass.ts';
import * as reflections from '../reflections/pass.ts';
import * as resolve from '../resolve/pass.ts';
import * as sceneCopy from '../scene-copy/pass.ts';
import * as shadows from '../shadows/pass.ts';
import * as skyDelighters from '../sky-delighters/pass.ts';
import * as surfaces from '../surfaces/pass.ts';
import * as terrain from '../terrain/pass.ts';
import * as trees from '../trees/pass.ts';
import * as undergroundCaves from '../underground-caves/pass.ts';
import * as water from '../water/pass.ts';
import * as waterfalls from '../waterfalls/pass.ts';
import * as weather from '../weather/pass.ts';
import * as worldMarkings from '../world-markings/pass.ts';
import * as worldScreens from '../world-screens/pass.ts';
import type { PassModule } from './pass-filter.ts';

export const DEFAULT_PASS_MODULES: Readonly<Record<string, PassModule>> = {
  ambient,
  'arch-optics': archOptics,
  'atmo-hifi-apply': atmoHifiApply,
  'atmosphere-hifi': atmosphereHifi,
  building,
  'caves-lighting': cavesLighting,
  clouds,
  'contact-shadows': contactShadows,
  craft,
  digging,
  'echo-stones': echoStones,
  ecology,
  fauna,
  groundcover,
  'habitat-lights': habitatLights,
  'hero-landmarks': heroLandmarks,
  'hifi-sky': hifiSky,
  'horizon-skirt': horizonSkirt,
  'micro-life': microLife,
  models,
  post,
  prepass,
  reflections,
  resolve,
  'scene-copy': sceneCopy,
  shadows,
  'sky-delighters': skyDelighters,
  surfaces,
  terrain,
  trees,
  'underground-caves': undergroundCaves,
  water,
  waterfalls,
  weather,
  'world-markings': worldMarkings,
  'world-screens': worldScreens,
};
