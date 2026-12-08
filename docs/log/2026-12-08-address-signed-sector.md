# address: the sector's second index is signed

Paul chose "Across counted from the centre line" for the sector grid (decision
`2026-12-08-sector-grid-geometry`, in PR 94). `encodeSector(i, j)` and `decodeSector`
now take and return `j` in [-2^15, 2^15), carried in the second word as a zigzag value
(0, -1, 1, -2 ... become 0, 1, 2, 3 ...), so sectors near the centre line have the
shortest words. The check is taken over the zigzag value, so every name that was valid
before is still valid; it now means a different sector across the ring (`tavu-mirel` is
`[113220, -2188]`). `SECTOR_J_MIN` is new; `SECTOR_J_LIMIT` is now 2^15.

The encoding amendment is recorded in `2026-12-08-sector-word-encoding.md`.
