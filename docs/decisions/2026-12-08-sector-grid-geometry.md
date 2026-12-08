# Where sectors sit on the ring

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul, 2026-12-08 (decision card: "Across counted from the centre line"), against the proposal to count from the -u edge

## Context

07 cuts the ring into a grid of square sectors named by two words (`tavu-mirel`), and a
position as kilometres from the sector's centre, but does not say where the grid starts,
which way the second index runs, or what happens where the ring's length or width is not
a whole number of sectors. The app shell turns addresses into places and back, so it
needs an answer, and once links are public it cannot change.

The app-shell task proposed counting across from the `-u` edge. Paul chose counting from
the centre line instead, because then the names of mid-ring sectors survive a change to
the ring's width.

## Decision

- Sector edge `S = ringspec.sectorSizeM(spec)`.
- **Along the ring**, sector `i` covers `[i·S, (i+1)·S)` metres of absolute `s` from
  `s = 0`, in the spin direction. The last one is cut short by the end of the ring.
- **Across**, `j` is a signed whole number counted from the centre line. Sector `j`
  covers `u` in `[(j - 1/2)·S, (j + 1/2)·S)`, so `j = 0` straddles the centre line and
  positive `j` runs toward `+u`. The edge sectors are cut short by the rims.
- A sector's centre is the middle of the part of it that is on the ring. A ring narrower
  than one sector has only `j = 0`, centred on the centre line.
- In link text, signed `j` is carried by zigzag (`n = j >= 0 ? 2j : -2j - 1`) inside the
  existing second sector word (the `address` package; until it supports signed `j`, the
  app shell maps it with `zigzagJ` / `unzigzagJ` in `apps/web/src/world.ts`).
- `x` is kilometres along from the sector's centre in the spin direction, `y` kilometres
  toward `+u`.
- A sector past the ring's last one (along, or `|j|` past the rim) is an error, and the
  page opens the ring at its start with a warning.
- A link with no sector opens the ring at `s = 0` on the centre line; a sector with no
  position opens its centre (until worldgen picks a viewpoint, 07).
- Heading in `look` is the same angle as `yaw` in core (0 = spin direction, positive
  toward `+u`), in degrees.

## Consequences

- Implemented in `apps/web/src/world.ts` (`placeFromAddress`, `sectorOf`), with a
  round-trip test through the link text.
- Changing `sectorSizeM` for a ring class after release moves every link on it, so
  sector sizes freeze at release with the sector words.
