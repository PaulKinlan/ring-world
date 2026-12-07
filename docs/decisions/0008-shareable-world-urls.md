# 0008. Worlds have clean, shareable URLs

- Status: accepted (the requirement); the exact syntax in `../design/07-world-addresses.md` is proposed
- Date: 2026-12-07
- Decided by: Paul

## Context
Paul wants a clean URL syntax for world generation so people can share a link.

## Decision
Every world and every place in it has a short, readable URL that fully determines it. Opening the URL on any machine generates the same place.

## Consequences
- World generation must be deterministic from what the URL carries (already a rule in 03 and 05).
- The URL scheme and the ring spec parameters are a public interface and need to stay stable.
- Generator changes must be versioned once links are public (open decision D10).
- Hosting must route every `/r/...` path to the game client (simple on Cloudflare Workers).
