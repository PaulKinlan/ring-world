# 0011. Plausible, then beautiful

- Status: accepted
- Date: 2026-12-07
- Decided by: Paul

## Context
D3 asked how strictly the game follows physics. Paul accepted the recommendation.

## Decision
Structure, motion and scale follow the formulas in `../design/01-physics-and-scale.md`. Air clarity, arch brightness and colour are art-directed. Each departure from physics is written down in the design doc where it applies.

## Consequences
Numbers in the ring spec stay physically consistent, so generated rings are coherent. Visual tuning is free, but documented, so other tools know what is deliberate.
