# @arcward/address

World links (design section 07): `/r/<ring>/<sector>/<x>,<y>?t=..&look=..`.

```ts
import { parseAddress, formatAddress, encodeSector, decodeSector } from '@arcward/address';

parseAddress('/r/Amber Hollow/tavu-mirel/4821.3,-112.8?t=0.82');
// { ring: 'amber-hollow', sector: 'tavu-mirel', x: 4821.3, y: -112.8, t: 0.82, overrides: {}, flags: [] }
formatAddress(a);          // canonical link: fixed parameter order, shortest numbers
encodeSector(113220, -2188) // 'tavu-mirel' (the second index counts from the centre line, so it can be negative)
decodeSector('tavu-mirek') // null: the check value catches the typo
```

The syllable table and encoding are documented in `src/syllables.ts`, `src/sector.ts`
and `docs/decisions/2026-12-08-sector-word-encoding.md`. They become permanent at public
release.
