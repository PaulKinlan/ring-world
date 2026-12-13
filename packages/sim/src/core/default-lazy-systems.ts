// Bundled default-on bare `/` lazy sim systems loaded via ONE dynamic import by
// `systems-lazy.ts` (`#5607`), collapsing 5 per-system HTTP fetches into one chunk while
// keeping all 10 opt-in sim systems split on demand.
import * as building from '../building/system.ts';
import * as echoStones from '../echo-stones/system.ts';
import * as ecology from '../ecology/system.ts';
import * as fauna from '../fauna/system.ts';
import * as markings from '../markings/system.ts';
import type { System } from './types.ts';

export interface LazySystemModule {
  readonly system?: System;
}

export const DEFAULT_LAZY_SYSTEM_MODULES: Readonly<Record<string, LazySystemModule>> = {
  building,
  'echo-stones': echoStones,
  ecology,
  fauna,
  markings,
};
