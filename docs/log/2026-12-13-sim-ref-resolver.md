# Sidekick reference resolution (#4869)

Fleet GPT-6.3 Astra. Implemented design 39 §4 in `packages/sim/src/sidekick-refs/`.

- Create one `createRefResolver(trustedAddress)` per private sidekick session. Its `handle(world, message)` checks the flag and address before doing geometry. It returns the v1 reply, omitting misses, or null for a rejected request. Bindings are unique and limited to the context card's six slots. Nothing runs per tick.
- `@target` uses the survey ray with live water and dig state, not survey discovery or repair. `@player` uses the sim view. Both use a 6 m radius. Slopes sample the current player ground on each side of the point. The test compares with the actual ray because the sim clamps pitch just short of vertical.
- `feature:nearest` searches 600 m in a 30° half cone, with wrapped distances and stable atlas-key ties. Explicit `feature:i/j/id` checks sector features first, then nearby walking-scale landmarks. Bare ids are ambiguous. No labels are copied. `places.name/list/forget` work on per-ring snapshots inside the trusted session. Only successfully looked-up owner names can return as place refs; the web card aliases them.
- Test-first: missing resolver failed collection; seven focused tests now pass, including water, sky, seams, ties, isolation and avoiding a walking search on a sector hit. Ran `fleet-heavy pnpm test sim`. No standalone workbench or GPU work for this handler.
- Printed budget: ran the existing `buildContextCard` with Node and counted just its binding lines including intervening newlines, using its conservative two ASCII characters/token estimate. Target + player + camp (6 m, grass, 14°) = 129 characters (~65 tokens); adding three 80 m peak handles at the same slope = 303 (~152). This measures the printed refs, not wire JSON.

Worker channel registration and trusted session provisioning are outside the owned folder (#5762, #5761). No live worker or page behavior is claimed here; #4881 owns the flag and web integration.
