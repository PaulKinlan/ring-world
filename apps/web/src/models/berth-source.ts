import type { CraftTier, RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';

// The default world-features chunk must not statically import opt-in hangar code.
export function berthSource(
  app: Pick<App, 'spec'> & Partial<Pick<App, 'flags'>>,
  refresh: () => void,
) {
  if (!app?.flags?.includes('starship-hangar')) return undefined;
  let berths: typeof import('../starship-docks/berths.ts') | undefined;
  void import('../starship-docks/berths.ts')
    .then((module) => {
      berths = module;
      refresh();
    })
    .catch((error) => obs.error(error, { kind: 'models.berths' }));
  return {
    fixtures(eye: RingPos, craft: { tier: CraftTier; mounted: boolean } | null) {
      return berths?.dockFixtures(app, eye, craft?.mounted === true && craft.tier === 'ship');
    },
    // The model listener can refresh before the hangar hears the route change.
    clear: () => berths?.clearBerths(app),
  };
}
