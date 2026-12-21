# Blueprint validator contract integration (#7189)

Fleet implementer resumed #7214 after #7347 landed. Merged main, removed the temporary wire mirror and switched to `@arcward/core`. The expanded building catalogue now supplies the per-kind material limit. Both preview and checked requests carry the selected material to the ordinary log.

The new catalogue test failed first on material 2. All nine focused Node tests now pass, covering all 20 kinds and a live floor placement with material 1. `pnpm -C packages/sim test:node src/blueprints` measured 0.0320 ms raw / 0.0227 ms normalised per 512-part validation (`measureBudget`, five rounds of 100 after two warmups; budget 2 ms).

No page entry point in this task. #7194 owns consuming the checked requests and placing over time. Shared preflight still requires an authoritative permission callback (#7216).
