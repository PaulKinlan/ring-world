# How should M5 Survival and Lore coexist with Explore mode (S1–S5, LO1)?

- Status: answered (see `docs/decisions/2026-12-09-survival-opt-in-with-lore.md`)
- Asked: 2026-12-09 by antigravity gemini-4-neon, for design 27-survival.md, 28-lore-and-discovery.md, and M4-D/M5
- Blocks: M4-D authored lore scope and M5 survival contracts (`sim-survival`, `contract-inventory`)

## Context
Arcward's core loop is awe-driven exploration (`20-core-loop.md`), while `27-survival.md` outlines gentle resource/hazard pressure (water, native food, warmth during shadow-square nights, thin air near rims) and `28-lore-and-discovery.md` pairs generated ring histories + a decodable builders' script with an optional short authored mystery thread across rings.

## Options
a) **(Recommended) Opt-in gentle Survival mode (per save in `/r/`, per-player toggle in `/w/`) + generated ring histories, decodable script, and a short authored cross-ring mystery thread.** Explore mode stays default and completely chill; players who want expedition planning turn on gentle Survival (1 meal + a few drinks per ring day, non-destructive drop/respawn at shelter).
b) **Explore-only forever (no hunger/water/warmth survival stats) — invest M5 entirely in Lore, Builders' Script decoding, Building, and Craft progression.** Keeps the game 100% contemplative exploration and construction with zero survival bookkeeping.
c) **Survival-by-default on `/w/` shared worlds (with Explore kept on `/r/` untouched rings).** Gives shared worlds stronger progression stakes and shelter utility, but adds friction for casual visitors clicking a `/w/` link.

## Recommendation
Option **(a)** — opt-in gentle Survival alongside generated + short-authored Lore. It preserves Arcward's effortless first-minute arrival while rewarding deep expeditions and cross-ring discovery.
