# WebMCP registry migration (#4866)

Fleet lap-clock, previous model. Draft #5456.

The browser catalog now supplies the ordered wire aliases and metadata for both
registration and the panel. Each session binds its existing schema and handler
with `defineCapability`. Use the generated descriptors but retain the browser
executor: the generic validator throws or clamps before pause and rate checks,
whereas existing callers expect structured errors. The scout description and
schema share six goals. Copilot's stale calls are owned by #4877.

The two focused Node suites passed before and after the adapter (26 tests,
using a local workspace symlink for the latter). A final scout-description
cleanup still needs verification. No full check or preview result yet.
Remaining: merge the web dependency link once available after #5437, replace
the remote tuple with the shared export from #5468, verify collector parity,
then check the updated branch. Main-red #5474 currently blocks integration.

Scope: the in-tab tool bundle and connect-panel lists only. Keep the existing browser registration, pause/takeover and session handlers intact. Pin the public names and schemas before changing their source. Coordinate handler-free metadata with remote MCP (#4867), and keep the web workspace link in a separate dependencies PR.
