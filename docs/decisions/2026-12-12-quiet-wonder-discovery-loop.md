# Make Arcward Fun Through Quiet Wonder, Visible Lore, and Subtle Discovery Goals

- Status: accepted
- Date: 2026-12-12
- Decided by: Paul, 2026-12-12 11:07 PST (card response on `#5375`, selecting "Quiet wonder & discovery")

## Context

First-time player feedback (`docs/reviews/2026-12-11-first-time-player-feedback.md`, `#4853`) showed that players find the ringworld visually compelling, but ask *"what's next?"* and rarely encounter monoliths, ruins, Builders' lore, or signs of life because key discovery features (`hero-landmarks`, `habitat-lights`, `lore-decoder`, `vista-hunts`, `first-lap`, `seed-carrying`, `ring-repairs`, `signal-fires`, `waypoints`) are either off by default behind `?flags=` or spread across a 50,000+ km ring without first-sight framing.

## Decision

Focus M3 graduation (`#4853`) and M4 discovery progression (`#5375`) on **quiet wonder & discovery**:

1. **Guaranteed first-sight evidence of life & mystery:** Frame initial arrival and sector landings (`app-sector-link-landing`, `first-light`) so players naturally spot a nearby Builder monolith, ruin, ancient beacon (`hero-landmarks`, `models`, `echo-stones`), or distant nocturnal settlement glow (`habitat-lights`) on the horizon without intrusive HUD arrows.
2. **Cohesive Builders' lore & inscription discovery:** Surface `packages/worldgen/src/lore` and `lore-decoder` naturally when approaching monoliths and ruins so every generated ring reveals its unique history and meaning.
3. **Subtle "what's next?" progression thread:** Consolidate and graduate quiet, non-arcade goals — `vista-hunts` (framed photographic clues), `first-lap` (cairn-to-ring-lap journey), and M4 shared-world discovery (`ring-repairs`, `seed-carrying`, `signal-fires`, `ring-of-the-day`) — into a calm, uncluttered progression loop while keeping noisy arcade telemetry overlays off bare `/`.

## Consequences

- `#5375` turns existing built M3/M4 systems from hidden opt-in flags into a cohesive exploration loop aligned with `#5374`'s serene bare `/` restraint.
- Demo-only / unauthenticated multiplayer presence stays hidden until real M4 backend presence lands (`#4852`, `#4859`).
- Every graduation step validates mobile and Metal 3 frame budgets alongside `#5376`.
