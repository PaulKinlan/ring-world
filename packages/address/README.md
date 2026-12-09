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
