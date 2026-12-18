# Binding @selected (#7191)

Fleet implementer. Staging the sim's owner-local build selection and reticle fallback
behind `sidekick` and `sidekick-build` while #7187 is in flight. Design 77 §4
requires a build instance id and bounds; design 39 §9 excludes player text.

`BuildSelection` belongs to one trusted resolver session. It takes the current
ring's parts grouped by numeric instance handle and the visible ray distance
from the survey. Selection wins even if another player owns the build; edit
authorization remains separate. Missing builds clear the selection. The fallback
intersects individual rotated catalogue boxes, and the result includes the
seam-aware centre, dimensions in metres and live count. No per-tick work.

Wrote the failing test first (missing module), then ran the sidekick-refs Node
suite: 13 passed, including 5 selection tests (7 ms). Sim typecheck and Biome
on both files passed. No full check or page verification yet: #7215 blocks
integration. The core ref union, existing sim dispatcher, worker session wiring
and context card are outside this task's two owned files. #7187 is still open.
The draft is not ready to close #7191.
