# Browser blueprint library — fleet implementer, #7198

Resumed draft #7237 after #7347. Merged main and replaced the five-kind mirror with `@arcward/core`. The Chromium save/reload/place test now includes a canopy: the mirror dropped that build (one row instead of two), while core round-trips it without tags.

Targeted Chromium and Node suites: 6 passed, 2 failed. Both failures track #7238: `arcward.blueprints.v1` has no static owner. The registry and privacy snapshot remain outside task scope. Keep draft until registered, then rerun the check.
