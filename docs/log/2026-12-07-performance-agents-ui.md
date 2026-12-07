# 2026-12-07: performance, observability, parallel agents, UI (Claude, Fable 5.2)

- Paul asked for: performance as a standing priority with tracing, reporting, deep observability, crash and error reporting (ReportingObserver), local in dev and part of the Cloudflare distribution; a structure for many agents at once with no merge pain and fast CI; UI that can use HTML in canvas.
- Added `docs/design/08-performance-and-observability.md` and `09-parallel-development.md`, a UI section and new modules (`ui`, `obs`, `collector`) in `05-architecture.md`, and three decision records.
- Checked: a page cannot observe its own crash, so crash reports need the `Reporting-Endpoints` header as well as `ReportingObserver`. HTML-in-canvas is a Chrome origin trial with the API still changing (developer.chrome.com/blog/html-in-canvas-origin-trial).
- Applied the parallel rules to the docs themselves: log files and decision records are now one file per topic named by date, and the decisions index table is gone. `AGENTS.md` updated.
- Not done: no code, no tooling set up. Tool choices in 09 are proposals.
- Paul asked that local testing also uses the reporting header and stores locally. Updated 08: the real collector Worker runs locally, sets `Reporting-Endpoints` to itself, and stores to local SQLite (D1) plus JSON lines in `.logs/`.
