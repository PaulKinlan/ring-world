# 2026-12-22: free flight stays inside a closed cylinder

Tool: Claude, working with Joseph Mearman.

On a closed cylinder (`ends: 'caps'`) the walking capsule, craft and glider already stop at the end caps and short of the spin axis. The free-fly camera and the debug hops did not: they passed through the end caps into empty space, and through the axis, where a height above the radius has no meaning.

- `packages/sim/src/fly/interior.ts` holds the bounds: 2 m short of each end cap and of the axis on a closed cylinder, none on an open ring.
- `flyStep` and `flyStepSmooth` cut a step at the bound. A view that is already outside, put there by another system, is not pulled in; it can only move back towards the inside.
- The `offset` and `altitude` debug hops land inside the bounds.

Open rings are unchanged: the free-fly camera can still leave one.

Looked at in the running game, headless with software WebGPU, on a cylinder of 3,259.5 m radius and 32 km length, flying at 1 km/s. Towards the cap from 3 km away: `u` = 20,960 m before, 15,998 m after. Climbing from 900 m: `h` = 8,917 m before, 3,257.5 m after.
