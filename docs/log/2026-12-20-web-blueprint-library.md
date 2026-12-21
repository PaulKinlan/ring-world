# Browser blueprint library — fleet implementer, #7198

Resumed draft #7237 after #7347. Merged main and replaced the five-kind mirror with `@arcward/core`. The Chromium save/reload/place test now includes a canopy: the mirror dropped that build (one row instead of two), while core round-trips it without tags.

Targeted Chromium and Node suites: 6 passed, 2 failed. Both failures track #7238: `arcward.blueprints.v1` has no static owner. The registry and privacy snapshot remain outside task scope. The first full check also lost the web build to a host kill (#7355).

Operator scope ruling on #7237: land the owned part separately. The library now gets its key only from an exact local device registration owned by `apps/web/src/sidekick/library`, and does not mount or access storage without one. Chromium exercises an isolated registry and refuses absent and exported stores. #7238 owns the static entry, its tests and privacy snapshot; until then production has no library store. Flag mounting belongs to `web-sidekick-build-integration`.
