// lighter-graphics-offer (issue #4569): when the game runs slowly on `high` for about 15 s,
// a small card offers lighter graphics; the answer is remembered. On by default;
// `?flags=no-lighter-graphics-offer` turns it off. Never shown with `?q=`, `?scale=fixed`
// or `?bench=` in the link.
import {
  applyOffer,
  browserOfferEnv,
  configureOffer,
  type OfferState,
} from '../perf-offer/offer.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

let state: OfferState | undefined;

const flag: FeatureFlag = {
  name: 'lighter-graphics-offer',
  task: 'lighter-graphics-offer',
  turnsOn:
    'a card that offers lighter graphics when the frame rate stays low on high quality, and later visits that remember the answer',
  defaultEnabled: true,
  configure(opts) {
    const search = (opts.location ?? globalThis.location).search;
    const mine = configureOffer(opts, browserOfferEnv(search));
    state = mine;
    return () => {
      if (state === mine) state = undefined;
    };
  },
  apply(app) {
    return state ? applyOffer(app, state) : undefined;
  },
};

export default flag;
