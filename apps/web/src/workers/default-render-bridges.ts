// Bundled default-on bare `/` Render Worker bridges loaded via ONE dynamic import by
// `render-bridges-lazy.ts` (`#5607`), collapsing 10 per-bridge HTTP fetches into one chunk
// while keeping all ~35 opt-in feature bridges split on demand.
import * as cavesLighting from '../caves-lighting/render-bridge.ts';
import * as echoStones from '../echo-stones/render-bridge.ts';
import * as ecology from '../ecology/render-bridge.ts';
import * as experiences from '../experiences/render-bridge.ts';
import * as fauna from '../fauna/render-bridge.ts';
import * as models from '../models/render-bridge.ts';
import * as seasonLook from '../season-look/render-bridge.ts';
import * as undergroundCaves from '../underground-caves/render-bridge.ts';
import * as weather from '../weather/render-bridge.ts';
import * as weatherCoupled from '../weather-coupled/render-bridge.ts';
import * as worldScreens from '../world-screens/render-bridge.ts';

export const DEFAULT_RENDER_BRIDGE_MODULES: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = {
  '../caves-lighting/render-bridge.ts': cavesLighting,
  '../echo-stones/render-bridge.ts': echoStones,
  '../ecology/render-bridge.ts': ecology,
  '../experiences/render-bridge.ts': experiences,
  '../fauna/render-bridge.ts': fauna,
  '../models/render-bridge.ts': models,
  '../season-look/render-bridge.ts': seasonLook,
  '../underground-caves/render-bridge.ts': undergroundCaves,
  '../weather/render-bridge.ts': weather,
  '../weather-coupled/render-bridge.ts': weatherCoupled,
  '../world-screens/render-bridge.ts': worldScreens,
};
