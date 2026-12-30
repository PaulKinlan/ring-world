# 2026-12-30: review and hardening of the cylinder interior bounds

Tool: Pi (review and hardening), 2026-12-30.

Reviewed PR #7488 (closes #7487) against the existing walking, craft and hull bounds,
merged `origin/main` into its branch (`9a9ad18cd`) and ran `pnpm check` (passed in 62 s
on `9a9ad18cd`, Node tests, typecheck, lint, build, bundle budget and the sim browser
suite).

Hardened the bounds implementation:

- The `offset` and `altitude` debug hops now clamp inside the interior bounds after the
  terrain floor correction, so the axis bound still holds if the floor height is above
  it.
- `interiorBoundsInto` treats a closed cylinder no larger than the 2 m clearance as
  having zero interior bounds instead of infinite ones.
- Added a system-level test that a view placed outside the end cap or axis bound by
  another system is not pulled in, cannot move further out, and can move back toward
  the inside, for both instant and `traversal-feel` flight.

The bounds helpers, the fly step cut and the open-ring behaviour are unchanged. The
2 m clearance constant remains duplicated with `player/system.ts`'s
`SPIN_AXIS_CLEARANCE_M`; left as a follow-up rather than widening this PR.
