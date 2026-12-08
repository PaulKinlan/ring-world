# Session log: fix #399 (convex bank lip capsule stall)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Date:** 2026-12-08
- **Issue:** #399 (`bug`, `found`, `size-M`)
- **Branch:** `antigravity/fix-399-convex-bank-lip`

## Cause

Both `sampleSurface` in `packages/worldgen/src/terrain/ground.ts` and `evalClearance` in
`packages/sim/src/player/capsule.ts` (`createHeightFieldGround`) approximated the capsule's
lower-hemisphere clearance using a single infinite tangent plane at the capsule centre:

```
minFootH = g(s, u) + r * (1 / nh - 1)
```

Over a convex edge such as a river bank lip (flat bank top transitioning to a walkable
`0.8 m/m` / ~38.7 deg inner face), the infinite tangent plane of the sloping face extends
upward above the actual flat bank top behind the capsule. In `groundFor`:

1. With `NORMAL_EPS_M = 0.5 m`, the central-difference normal began tilting forward up to
   0.5 m before the lip while `g(s, u)` was still flat, causing `minFootH` to rise by ~2.7 cm
   above the flat bank top.
2. `stepCapsule` projected the walk vector downward along the downhill-tilted `hitNormal`
   while `minFootH` was rising ahead, causing `sweepCapsule` to hit almost immediately on
   every slide iteration. The player crept forward at ~7–12 cm/s (0.24 m over 2.0..4.0 s on
   `amber-reach` at `s = 10,476,000 m, u = 7,875 m`) with foot height rising ~2 cm before
   finally dropping over the lip around 6 s.

## Fix

1. **Lower-hemisphere support envelope (`packages/worldgen/src/terrain/ground.ts`,
   `packages/sim/src/player/capsule.ts`):**
   Replaced the single-centre tangent plane with the true lower-hemisphere support envelope
   over the footprint disk `ox^2 + oy^2 <= r^2`:
   ```
   minFootH = max_{ox^2 + oy^2 <= r^2} ( g(s + ox, u + oy) - (r - sqrt(r^2 - ox^2 - oy^2)) )
   ```
   - Evaluates the centre, 8 rim probes at `0.85 * r`, and the analytic planar contact point
     `(r * dhds * nh0, r * dhdu * nh0)`.
   - On planar/gently curved terrain, takes the exact planar fast path (recovering
     `g + r * (1 / nh - 1)` identically).
   - On curved or kinked terrain (convex lips, concave creases, cliffs), refines `(ox, oy)`
     on the disk with a 6-step shrinking 2D compass search aligned to the uphill and contour
     axes (zero heap allocations, pure IEEE-754 arithmetic).
   - By the envelope theorem / sphere-point contact geometry, the outward contact normal
     `(-ox / r, -oy / r, sqrt(r^2 - d^2) / r)` matches the exact gradient normal of
     `minFootH(s, u)` on smooth slopes, concave creases, and convex lips alike. When terrain
     at a nonzero horizontal offset rises above `h + r` while the capsule centre is above
     ground, reports a horizontal cylindrical wall normal (`nh = 0`) without lifting onto
     cliffs.
   - In `ground.ts` bisection, keeps the contact normal from the penetrating side `hi` (rather
     than re-sampling the non-penetrating side `lo`) so sharp ramps and walls report their
     own normal.
2. **O(1) pure vertical sweep fast path (`ground.ts`, `capsule.ts`):**
   When `ds === 0 && du === 0`, horizontal position never changes so `minFootH` is constant;
   downward ground probes and downhill snaps now solve contact in one `sampleSurface` /
   `evalClearance` call instead of bisecting 14–20 times at the same `(s, u)`.

## Measurements

Reproduced and verified locally on `darwin-arm64`:

- **`WATER_CAPTURE_DIR=/tmp/x-399-* pnpm --filter @arcward/sim exec vitest run --silent=false src/water/capture.test.ts`**
  (`amber-reach`, small preset, river at `s = 10,476,000 m, u = 7,875 m`, walking from 3 m up the bank):
  - **Before:** `t = 2 s` `ds = 2.56 m`, `t = 4 s` `ds = 2.79 m` (only 0.24 m in 2 s; `h` rose
    from `4.496 m` to `4.515 m` by `t = 6 s`), `dry walk tick` `0.4162 ms` (flag off) /
    `0.4208 ms` (flag on), tick median `0.4388 ms` / p99 `1.8308 ms`.
  - **After:** `t = 2 s` `ds = 2.68 m` (2.80 m total = 1.40 m/s), `t = 4 s` `ds = 5.24 m`
    (2.66 m across the lip into the river, `h = 3.804 m`, zero stall), `dry walk tick`
    `0.1024 ms` (flag off) / `0.1069 ms` (flag on, **~4.1x faster**), tick median
    `0.0972 ms` / p99 `0.3682 ms` (**~4.5x / 5.0x faster**).
- **`packages/sim/src/player/system.test.ts` controller tick benchmark (hilly ground, budget 0.3 ms):**
  - **Before:** `26.67 us`
  - **After:** `2.09–2.23 us` (**~12x faster**)

## Tests added / updated

- `packages/worldgen/src/terrain/ground.test.ts`:
  - Added regression test walking `groundFor(ctx)` across the `amber-reach` river bank lip
    checking that resting foot height never exceeds the highest real ground under the capsule
    footprint.
  - Updated the falling-capsule test to check the true geometric invariant (foot `>= g`,
    lower hemisphere touches `heightAt(ts0, s - ns * r, u - nu * r)`, and clears the footprint
    disk) rather than the old planar tangent-plane identity (the test coordinate sits on a
    curved edge where the old tangent plane floated 6 cm above terrain).
- `packages/sim/src/player/capsule.test.ts`:
  - Added regression test crossing convex `0 -> -0.8 m/m` bank lips at 0 deg, 16.5 deg, and
    45 deg azimuths (both downhill and back uphill) with zero upward bump and full walk speed.
- `packages/sim/src/player/system.test.ts`:
  - Added end-to-end regression test on `amber-reach` walking 4 s from 3 m up the bank over
    the convex lip into the river without stalling.

## Checks

- `pnpm --filter @arcward/worldgen --filter @arcward/sim exec vitest run --project node`:
  `@arcward/worldgen` 22/22 files (90/90 passed, 1 skipped), `@arcward/sim` 13/13 files
  (85/85 passed, 1 skipped).
- `WATER_CAPTURE_DIR=/tmp/x-399-after pnpm --filter @arcward/sim exec vitest run --silent=false src/water/capture.test.ts`:
  passed (`dry walk tick` `0.1024 ms` / `0.1069 ms`, median `0.0972 ms`, p99 `0.3682 ms`).
- `pnpm check`: `node tools/check/src/cli.ts` passed (`layers, imports, determinism, task files, wgsl`)
  and Turbo `33 successful, 33 total` across 12 affected packages (`37.1 s`, including browser tests).
