# Graduate mature features out of URL flags into core with easy in-game options

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (in conversation)

## Context
Many mature M1.5–M6 features (audio soundscape, craft/flight, living-world visuals, HUD panels, exploration tools, comfort/quality controls) accumulated behind `?flags=<name>` query parameters during parallel development. Paul directed: "I don't want so much to be behind flags. I want them in core. If needed make easy selectable options."

## Decision
1. **Graduate mature, tested features into core (default-on on bare `/`)** rather than leaving them hidden behind `?flags=...` URL parameters.
2. **Expose user-facing modes and toggles as easy selectable in-game Options/Settings controls** (persisted locally, accessible from the HUD), instead of requiring query flags.
3. **Keep `?flags=...` only for genuinely experimental/unfinished work in progress or debug/opt-out switches** (e.g., `?flags=no-<name>` emergency opt-outs or benchmark harness overrides), and maintain frame budgets via quality tiers and automatic governor scaling.

## Consequences
- Every visitor landing on `/` gets the full, cohesive living ring experience out of the box.
- Feature graduation proceeds in clean, verified waves (starting with default-on audio after first gesture, unified Options panel, living-world/craft/exploration features) while keeping `pnpm check` and real-GPU budgets green.
