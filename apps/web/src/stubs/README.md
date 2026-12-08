# Stand-ins

Stand-ins for parts that are built by other tasks in the same wave. Each one has the
signature the task file promises, and just enough behaviour for the page to boot and
for the app-shell tests to run. When the real one merges, change the import in the one
file that uses it (named below) and delete the stand-in.

| Stand-in | Real one | Task | Used by |
| --- | --- | --- | --- |
| `light.ts` | `@arcward/light` | `light` | `src/world.ts` |
| `worldgen.ts` | `startWorldgenWorker` in `@arcward/worldgen` | `worldgen-terrain` | `src/workers/worldgen.ts` |

The render and sim stand-ins were swapped for `@arcward/render` and `@arcward/sim` by task
`walking-skeleton` (#90).
