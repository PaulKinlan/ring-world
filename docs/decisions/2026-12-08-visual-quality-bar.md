# The graphics must be incredible: a No Man's Sky-class visual bar

- Status: accepted (the requirement); the design in `../design/33-visual-target.md` and `../design/34-rendering-pipeline.md` is proposed
- Date: 2026-12-08
- Decided by: Paul

## Context
Paul reviewed the concept sketches and judged them too low fidelity. Arcward is meant to
be a universe people love walking around and exploring.

## Decision
The graphics have to be incredible and high fidelity, in the class of No Man's Sky. This
is a quality bar, not a look to copy. Paul accepts the extra complexity. The bar is
written down in AGENTS.md (rule 11) and the implementation plan (section 19), so every
agent treats visual quality as a standing requirement.

## Consequences
Design sections 33 (target, pillars, reference views) and 34 (pipeline, tiers, budgets)
define the bar. M1 keeps its frozen scope; the M1.5 milestone carries the rendering
tasks that reach the bar. Visual pull requests attach reference-view screenshots and
real-GPU numbers. A WebGPU proof scene lives in `demos/proof-of-look/`.
