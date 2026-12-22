# 2026-12-22: walking and free flight stay inside a closed cylinder

Tool: Claude, working with Joseph Mearman.

On a closed cylinder (`ends: 'caps'`) the craft, glider and walking capsule already stop short of the spin axis, and the craft and glider stop at the ends. Two cases were open: a walker could step past the end cap, because the ground height carries on past `widthM / 2` and nothing there blocks the capsule, and the free-fly camera and the debug hops could pass through the end caps and the axis, where a height above the radius has no meaning.

- `packages/sim/src/fly/interior.ts` holds the bounds: 2 m short of each end cap and of the axis on a closed cylinder, none on an open ring.
- `flyStep` and `flyStepSmooth` cut a step at the bound. A view that is already outside, put there by another system, is not pulled in; it can only move back towards the inside.
- The walking capsule stops one capsule radius from the end cap. That limit and the existing axis limit are now in `packages/sim/src/player/containment.ts`, since `player/system.ts` is at its line cap.
- The `offset` and `altitude` debug hops land inside the bounds.

Open rings are unchanged: the free-fly camera can still leave one.
