# Where sectors sit on the ring

- Status: proposed
- Date: 2026-12-08
- Decided by: Claude (Opus 5.5), task `app-shell` (issue #20); for Paul to accept

## Context

07 cuts the ring into a grid of square sectors named by two words (`tavu-mirel`), and a
position as kilometres from the sector's centre, but does not say where the grid starts,
which way the second index runs, or what happens where the ring's length or width is not
a whole number of sectors. The app shell turns addresses into places and back, so it
needs an answer, and once links are public it cannot change.

## Decision

- Sector edge `S = ringspec.sectorSizeM(spec)`.
- Along the ring, sector `i` covers `[i·S, (i+1)·S)` metres of absolute `s` from `s = 0`,
  in the spin direction. The last one is cut short by the end of the ring.
- Across, sector `j` covers `[j·S, (j+1)·S)` metres measured from the `-u` edge of the
  ring (`u = -width/2`). The last one is cut short by the far edge.
- A sector's centre is the middle of the part of it that is on the ring. So on a ring
  narrower than one sector, the one band across is centred on the centre line, and `y`
  is simply the distance from it.
- `x` is kilometres along from that centre in the spin direction, `y` kilometres toward
  `+u`.
- A sector index past the ring's last sector (along or across) is an error, and the
  page opens the ring at its first sector with a warning.
- A link with no sector opens the ring at `s = 0` on the centre line; a sector with no
  position opens its centre (until worldgen picks a viewpoint, 07).
- Heading in `look` is the same angle as `yaw` in core (0 = spin direction, positive
  toward `+u`), in degrees.

## Consequences

- Implemented in `apps/web/src/world.ts` (`placeFromAddress`, `sectorOf`), with a
  round-trip test through the link text.
- Changing `sectorSizeM` for a ring class after release moves every link on it, so
  sector sizes freeze at release with the sector words.
