# 2026-12-09: main red #3183, scenic tour generator list

- Main failed at 755bbc3: `apps/web/src/scenic-tour/scenic-tour.test.ts` required every live
  worldgen generator to be in the hand-written itinerary list, and `badlands-hoodoos-v1` was
  added to `@arcward/worldgen` without one.
- Fix: a hand-written itinerary for `badlands-hoodoos-v1`, and the test now asks what matters:
  every live generator gets a five-stop tour (hand-written or derived by the existing
  fallback), and every hand-written itinerary names a live generator. Adding a generator no
  longer turns main red (AGENTS.md rule 8).
- Reproduced the failure on main first; the scenic tour tests pass after (8 of 8).
