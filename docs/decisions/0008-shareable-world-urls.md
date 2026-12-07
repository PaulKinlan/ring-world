# 0008. Worlds have clean, shareable URLs

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
Paul wants a clean URL syntax for world generation so people can share a link.

## Decision
Every world and every place in it has a short, readable URL that fully determines it. Opening the URL on any machine generates the same place.

The syntax is `/r/<ring>/<sector>/<x>,<y>`: the ring name is the seed, the sector is a named region (two generated, pronounceable words), and the coordinates are kilometres within it. Full details in `../design/07-world-addresses.md`.

Links keep working: once the game is public, every released generator version stays loadable, and old links carry `gen=N`.

## Consequences
- World generation must be deterministic from what the URL carries (already a rule in 03 and 05).
- The URL scheme and the ring spec parameters are a public interface and need to stay stable.
- Generator changes must be versioned once links are public, and old versions kept and tested for ever. The generator must stay small and pure to make that cheap.
- The sector word encoding and the name hashing are frozen at public release too.
- Hosting must route every `/r/...` path to the game client (simple on Cloudflare Workers).
