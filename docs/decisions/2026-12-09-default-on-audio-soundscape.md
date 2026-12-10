# Turn on procedural M2 soundscape in core after first user gesture

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (answering `docs/questions/2026-12-09-default-on-audio-soundscape.md`)

## Decision
Enable the procedural M2 audio soundscape **by default in core after the first user gesture**, paired with a compact HUD mute and WCAG 2.2 AA captions toggle (with `?flags=no-audio-soundscape` opt-out and easy in-game Options toggle).

## Consequences
- Visitors hear the living ring automatically on first interaction with zero autoplay errors and ~0.05 ms/quantum CPU cost.
