# @arcward/address

World links (design section 07 & decision `2026-12-08-shared-world-address`):
`/r/<ring>/<sector>/<x>,<y>?t=..&look=..` (untouched generated ring) and
`/w/<ring>/<sector>/<x>,<y>?t=..&look=..` (the ring's canonical shared world).

```ts
import {
  parseAddress,
  formatAddress,
  toSharedAddress,
  toUntouchedAddress,
  encodeSector,
  decodeSector,
} from '@arcward/address';

parseAddress('/r/Amber Hollow/tavu-mirel/4821.3,-112.8?t=0.82');
// { ring: 'amber-hollow', sector: 'tavu-mirel', x: 4821.3, y: -112.8, t: 0.82, overrides: {}, flags: [] }
parseAddress('/w/amber-hollow/tavu-mirel/4821.3,-112.8?t=0.82');
// { ring: 'amber-hollow', shared: true, sector: 'tavu-mirel', x: 4821.3, y: -112.8, t: 0.82, overrides: {}, flags: [] }
formatAddress(a);            // canonical link: fixed parameter order, shortest numbers
formatAddress(toSharedAddress(a));    // /w/... at the same spot
formatAddress(toUntouchedAddress(a)); // /r/... at the same spot
encodeSector(113220, -2188)  // 'tavu-mirel' (the second index counts from the centre line, so it can be negative)
decodeSector('tavu-mirek')   // null: the check value catches the typo
```

The syllable table and encoding are documented in `src/syllables.ts`, `src/sector.ts`
and `docs/decisions/2026-12-08-sector-word-encoding.md`. They become permanent at public
release.

## The ring of the day (`src/daily/`, design 51)

```ts
import { dayOf, formatAddress, msUntilNextDay, ringOfTheDay } from '@arcward/address';

const today = ringOfTheDay(dayOf());      // the same ring for everyone, turning at 00:00 UTC
formatAddress(today.address);             // '/r/lokon-fintis?class=orbital' on 2026-12-11
today.kind;                               // which pool entry it was dealt from
msUntilNextDay();                         // for the countdown
ringOfTheDay('2028-02-29');               // any date from 0001-01-01 to 9999-12-31
```

A pure function of the date: nothing is stored or hosted. The pool (`src/daily/pool.ts`) is
data: every ten days hold four small rings, two Bishop rings, two tuned rings, one orbital
and one closed cylinder, in an order shuffled per ten days; never a great ring. Names are
two words from the syllable table and cannot repeat for 140,625 days. Changing the pool,
the draw or the root seed changes every day's ring, past days included; a pinned test says
so. Decision: `docs/decisions/2026-12-11-ring-of-the-day-pool-and-draw.md`.
