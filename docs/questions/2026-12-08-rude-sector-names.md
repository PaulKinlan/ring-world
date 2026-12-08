# Should sector names be filtered for rude words before links are frozen?

- Status: answered (see ../decisions/2026-12-08-rude-sector-names-before-release.md)
- Asked: 2026-12-08 by Claude (Opus 5.5), for task `address` (issue #12)
- Blocks: nothing yet. It must be settled before public release, because sector names
  become part of links that must keep working (decision 0008).

## Context
Sector names such as `tavu-mirel` are made from a 375-syllable table
(`packages/address/src/syllables.ts`) and are reversible, with no lookup table. The table
leaves out letters and codas that make most short rude English words, but some still
appear across syllable boundaries. In a sweep of 1.5 million sectors on a great-ring
sized grid, about 1 in 1,000 names contains `pis`, and about 1 in 4,000 contains one of
a short list of ruder words (`fuk`, `dik`, `arse`, `penis`, `nazi`, `rape` and similar).

## Options
a) Accept it for now and decide before release. Nothing changes; the encoding is not
   frozen until public release, so a filter can still be added then.
b) Add a deny-list now. Names containing a listed word are skipped, so each sector maps
   to the next clean name. Still reversible, but encoding needs a precomputed skip table
   per word length (a few kilobytes) and the deny-list itself is frozen at release.
c) Never filter. Rare odd names are part of the charm, and a frozen deny-list is one
   more thing that can never change.

## Recommendation
a): the M1 prototype is not public and links may still break, so there is no cost in
waiting; decide b) or c) when preparing the release, with the real sector sizes from
`ringspec` known.
