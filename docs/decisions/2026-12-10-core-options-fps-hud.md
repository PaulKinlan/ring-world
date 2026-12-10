# Promote compact FPS and expandable GPU profiler toggle into core Options

- Status: accepted
- Date: 2026-12-10
- Decided by: Paul (in conversation)

## Context
A full live FPS, frame-time sparkline, and GPU pass profiler already exists behind `?flags=perf-profiler` (`Alt+Shift+O`), but visitors cannot discover or toggle it from the UI without knowing the URL flag. Per `docs/decisions/2026-12-09-graduate-flags-to-core-with-options.md`, user-facing tools should live in core Options rather than behind query flags.

## Decision
1. **Add a `Show FPS / Perf HUD` toggle directly to the core Options panel**, defaulting to **off** with **zero runtime, DOM, or GPU overhead when disabled** (lazy-loaded via dynamic `import()` only when enabled).
2. **When enabled** (via Options toggle, `Alt+Shift+O`, or legacy `?flags=perf-profiler` URL alias), display a compact corner FPS / frame-time readout pill that expands on click into the full 300-frame sparkline, p50/p95/p99 & `>20 ms` hitch telemetry, top GPU pass bars, and one-click Copy JSON Snapshot.
3. **Persist the toggle state** in `localStorage` via `OptionsSettings`.

## Consequences
- Tracked in `#4604`.
- Anyone testing performance on any device can turn on live FPS and GPU pass timing in one click from Options without editing the URL.
