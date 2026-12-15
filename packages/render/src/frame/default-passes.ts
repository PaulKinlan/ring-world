// Bundled Stage-1 Frame-1 core render passes loaded via ONE dynamic import by `passes-lazy.ts`
// before Frame 1 (`#5607`, `#6353`, `#6420`). Secondary M1.5 HiFi passes and desktop-only world
// passes live in `./stage2-hifi-passes.ts` and `./stage2-world-passes.ts` so Stage-1 boot pays
// zero bytes/parse for passes deferred past Frame 1 or dropped on mobile/low-start.
import * as atmoHifiApply from '../atmo-hifi-apply/pass.ts';
import * as atmosphereHifi from '../atmosphere-hifi/pass.ts';
import * as hifiSky from '../hifi-sky/pass.ts';
import * as horizonSkirt from '../horizon-skirt/pass.ts';
import * as post from '../post/pass.ts';
import * as resolve from '../resolve/pass.ts';
import * as terrain from '../terrain/pass.ts';
import * as water from '../water/pass.ts';
import type { PassModule } from './pass-filter.ts';

export const DEFAULT_PASS_MODULES: Readonly<Record<string, PassModule>> = {
  'atmo-hifi-apply': atmoHifiApply,
  'atmosphere-hifi': atmosphereHifi,
  'hifi-sky': hifiSky,
  'horizon-skirt': horizonSkirt,
  post,
  resolve,
  terrain,
  water,
};
