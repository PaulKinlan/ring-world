// Bundled Stage-2 M1.5 HiFi render passes loaded asynchronously after Frame 1 (`#6353`, `#6420`).
// Active across both desktop and low-start (`m15-hifi`, `dropOnLowStart: false`), so keeping them
// in their own chunk lets Frame 1 draw without downloading or parsing them synchronously.
import * as ambient from '../ambient/pass.ts';
import * as clouds from '../clouds/pass.ts';
import * as contactShadows from '../contact-shadows/pass.ts';
import * as groundcover from '../groundcover/pass.ts';
import * as microLife from '../micro-life/pass.ts';
import * as prepass from '../prepass/pass.ts';
import * as reflections from '../reflections/pass.ts';
import * as sceneCopy from '../scene-copy/pass.ts';
import * as shadows from '../shadows/pass.ts';
import * as skyDelighters from '../sky-delighters/pass.ts';
import * as surfaces from '../surfaces/pass.ts';
import * as trees from '../trees/pass.ts';
import * as waterfalls from '../waterfalls/pass.ts';
import type { PassModule } from './pass-filter.ts';

export const STAGE2_HIFI_PASS_MODULES: Readonly<Record<string, PassModule>> = {
  ambient,
  clouds,
  'contact-shadows': contactShadows,
  groundcover,
  'micro-life': microLife,
  prepass,
  reflections,
  'scene-copy': sceneCopy,
  shadows,
  'sky-delighters': skyDelighters,
  surfaces,
  trees,
  waterfalls,
};
