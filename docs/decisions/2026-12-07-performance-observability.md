# Performance is a standing priority, with built-in observability

- Status: accepted (the requirement); the design in `../design/08-performance-and-observability.md` is proposed
- Date: 2026-12-07
- Decided by: Paul

## Context
Paul wants performance kept as a priority, with performance tracing and reporting, deep observability, and crash and error reporting using the browser's reporting observer. Logging is local in development and part of the Cloudflare distribution in production.

## Decision
Performance budgets are part of the design. All tracing, metrics, errors and crash reports go through one `obs` layer. In development it writes to the console, an overlay and local log files. In production it reports to a collector that is part of the Cloudflare Worker serving the game. `ReportingObserver` is used for reports the page can see, and the `Reporting-Endpoints` header for those it cannot, such as crashes.

## Consequences
Observability exists from the first prototype, not added later. A collector Worker is part of the repo. Telemetry must carry no personal data, since the project is public.
