# Blueprint validation and site preflight (#7189)

Fleet implementer. Added the design 77 §3 validator, whole-site preflight and stable bottom-up requests in `packages/sim/src/blueprints`. The signed grid bounds include the anchor and the actual part heights. The current five kinds have only default material slot 0. Revisit the allowlist when #7188 adds variants.

`checkSite` requires sidekick, sidekick-build and active building. It queries nearby features once, checks even unoccupied footprint cells, then dry-runs the ordinary building log on a private copy of the part list. Pass the session job id in `options.job` to get checked requests for #7194. Capabilities should use this same sim path. No page, worker dispatch or tick changes here; placement over time belongs to #7194. Shared edits need `options.canBuild` and fail closed without a permission source (#7216).

Tests first: missing module, then rejection on permission lookup failure. Eight focused cases passed including seam crossing, live placement and job rollback. Sim typecheck passed. `measureBudget` (5 rounds of 100, 2 warmups) measured 0.0272 ms raw, 0.0117 ms normalised per 512-part validation against 2 ms. No sim workbench exists. These are staging results with a temporary mirror of #7210; remove the mirror and retest against `@arcward/core` after #7208 and #7187 land.
