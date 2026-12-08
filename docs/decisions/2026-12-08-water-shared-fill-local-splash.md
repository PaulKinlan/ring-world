# Water changes are a shared deterministic fill; splashing is local

- Status: accepted
- Date: 2026-12-08
- Decided by: Paul

## Context
Choice WA2 in `docs/design/35-water.md`: how water moves when players dig next to it.

## Decision
Where water ends up after an edit is computed by a deterministic fill resolver on the CPU and saved as a water op with its fill curve. The flow on the way is a cosmetic GPU simulation near the player only.

## Consequences
- Everyone, including late joiners, sees the same level at the same world time.
- Finite bodies are solved with volume conservation; touching several bodies ends at the lowest level (35).
- The cosmetic simulation may differ between machines and never feeds gameplay.
