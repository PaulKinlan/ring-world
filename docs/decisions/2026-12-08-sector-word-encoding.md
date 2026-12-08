# Sector words and canonical link details

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul, 2026-12-08 (decision card: "Made-up words, re-confirm at release"); proposed by Claude (Opus 5.5), task `address` (issue #12)

## Context
07 says what a world link contains but leaves the encoding of sector names, number
precision and some parameter names open. These details become permanent once links are
promised to keep working (0008), so they are recorded here.

## Decision
- **Syllables:** onset `b d f g h k l m n p r s t v z`, vowel `a e i o u`, optional coda
  `n r l s`: 375 syllables. Every syllable starts with a consonant, so words split one way.
- **Words:** bijective variable-length numbering in base 375, most significant syllable
  first, so small numbers give short words and no number has two spellings.
- **Sector name:** `<word(i)>-<word(n * 16 + check)>`, where `n = zigzag(j)` (see the
  change below; `j` is signed, in [-2^15, 2^15)) and `check` is a 4-bit hash of `i` and `n`. `i` in [0, 2^32) needs at most 4 syllables, `j` at most 3. The hash salt is
  chosen so that 07's example `tavu-mirel` is valid.
- **Precision:** position x, y and override numbers to 3 decimals (metres for km
  values); `t` to 3 decimals; `look` and `alt` to 1 decimal. Heading wraps to [0, 360);
  `t=1` is `t=0`.
- **Parameter names:** `radius` and `width` in km for a hand-set ring size; `day` takes
  `s`, `m`, `h` or `d` (a bare number is hours) and is printed in the largest unit that
  divides it exactly.
- **Tolerance:** a bad ring, sector or position is an error; a bad optional parameter is
  dropped and unknown parameters are ignored, so a damaged extra never loses the place.
- **Flags** are deduplicated and sorted in the canonical link.
- **`/w/`** links (shared worlds, M4) are recognised and reported as not supported yet.

## Change, 2026-12-08: the second index is signed
Paul decided (decision card: "Across counted from the centre line") that sectors across
the ring are numbered from the centre line, so `j` can be negative
(`2026-12-08-sector-grid-geometry.md`). The second word carries `zigzag(j) * 16 + check`,
where `zigzag(j)` is `2j` for `j >= 0` and `-2j - 1` for `j < 0`, and the check is taken
over `i` and `zigzag(j)`. Every name that was valid before is still valid.

## Consequences
- Accepted for building now. Paul re-confirms the scheme before public release, together
  with the rude-word filter, because that filter may change the syllable table. Only
  after that is it frozen.
- Any change to the syllable table, the numbering or the check after release breaks
  links, so these are frozen at release with golden tests.
- Rude-word filtering is open: `docs/questions/2026-12-08-rude-sector-names.md`.
- When `/w/` arrives, `WorldAddress` in `core` needs a field for it (a `contract` PR).
