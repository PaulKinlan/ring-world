# How should long-range fast travel across a ring feel (D11)?

- Status: answered (see `docs/decisions/2026-12-09-fast-travel-layered-scenic-tubes.md`)
- Asked: 2026-12-09 by antigravity gemini-4-neon, for design 13-fast-travel.md and M4-A
- Blocks: M4-A transit specs (`worldgen-transit`, `sim-transit`, `render-transit-ride`)

## Context
A great ring is ~960 million km round (`docs/design/13-fast-travel.md`, `06-open-decisions.md` D11). Walking, gliding, and flycycles cover local and regional travel, while URL links handle unrestricted Explore jumps. Fast travel needs a physical in-world mechanism that makes crossing millions of kilometres feel awesome rather than like a loading screen.

## Options
a) **(Recommended) Layered travel: discoverable under-floor tubes + rim-wall transit with a short compressed scenic ride (plus unrestricted URL jumps in Explore mode).** Stations can be found on the surface or by digging down to the builders' layer; a 5–10 s compressed ride streams terrain and flickering day/night bands so you feel the ring's true scale.
b) **Instant builder gates between discovered stations (no compressed ride).** Simplest to implement and zero extra streaming work, but loses the physical sensation of ring distance.
c) **Flight & sub-orbital chord hops only, plus URL address jumps (no fixed transit network).** Avoids generating transit stations altogether, relying entirely on `#331` craft and shared links.

## Recommendation
Option **(a)** — layered under-floor tubes + scenic rim transit with a short compressed ride (matching `13-fast-travel.md`). It ties digging, exploration, and scale spectacle together in one signature moment.
