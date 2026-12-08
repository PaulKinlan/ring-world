# Stand-ins

Stand-ins for parts that are built by other tasks in the same wave. Each one has the
signature the task file promises, and just enough behaviour for the page to boot and
for the app-shell tests to run. When the real one merges, change the import in the one
file that uses it (named below) and delete the stand-in.

| Stand-in | Real one | Task | Used by |
| --- | --- | --- | --- |
| `ringspec.ts` | `@arcward/ringspec` | `ringspec` (#25) | `src/world.ts` |
| `light.ts` | `@arcward/light` | `light` | `src/world.ts` |
| `render.ts` | `startRenderWorker` in `@arcward/render` | `render-core` (#24) | `src/workers/render.ts` |
| `sim.ts` | `startSimWorker` in `@arcward/sim` | `sim-core` (#26) | `src/workers/sim.ts` |
| `worldgen.ts` | `startWorldgenWorker` in `@arcward/worldgen` | `worldgen-terrain` | `src/workers/worldgen.ts` |
