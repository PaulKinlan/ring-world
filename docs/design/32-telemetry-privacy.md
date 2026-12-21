# 32. Telemetry privacy

Status: **proposal for Paul to edit.** Choices TP1 and TP3 are decided; TP2 is open. Builds
on the privacy rules in 08. This is a design, not legal advice: it needs a proper check
before public launch, especially for the EU and UK.

## Principles

1. **Collect what makes the game faster and more stable, nothing else.**
2. **Nothing that identifies a person**, in single player. Multiplayer accounts change
   that (below) and are handled separately.
3. **Say what is collected, in the game, in plain words**, and let people turn it off.
4. **The public repo shows exactly what is sent**: the record schema lives in `obs`.

## What is collected

| Data | Example | Why | Personal? |
| --- | --- | --- | --- |
| Performance | Frame time percentiles, GPU time per pass | Budgets (08) | No |
| Errors and crashes | Stack trace, WebGPU error, crash report | Fixing bugs | No, once scrubbed (below) |
| Device class | Allowlisted GPU vendor group (otherwise `unknown`) and tier, core count, browser version | Group results by hardware | Low on its own; kept coarse |
| World address | Ring and position | Reproduce the problem (08) | **Possibly**: see below |
| Gameplay events | Time to first discovery, deaths | Tuning (31, 27) | No |
| Session id | Random, per visit | Group one visit's records | No |

Never collected: names, emails, account ids (single player), precise location, IP
addresses in storage, typed text, screenshots, input recordings, session replay.

## The ring name problem

Ring names are whatever the player typed (07). Someone can name a ring after a person,
a street or a private joke. So the world address, which 08 attaches to every record,
can carry personal text.

**Decided (TP1, decision `2026-12-08-obs-record-semantics`, point 5):** telemetry carries
the **exact shareable world link** (`formatAddress`: ring name as typed, sector, exact
position, heading, time, and canonical overrides/flags) so any error or performance report
opens in one click without needing a seed-only debug route. Emails, URL fragments, and
non-address query parameters (such as secrets or tokens) are still stripped.

## Network data

The serving Worker sees IP addresses, as every server does. The collector does not
store them, and does not derive more than a country from them, if that (TP2).

## Scrubbing

- Stack traces are mapped to source in the collector (08), and file paths are
  reduced to repo-relative paths.
- Error messages and stacks are passed through a filter that drops email addresses,
  non-address query strings and long free text; `/r/<name>` world paths are kept so
  reports stay reproducible.
- Browser reports (`ReportingObserver`, `Reporting-Endpoints`) have URLs reduced to
  origin-relative paths without query strings.

## Turning it off

- The settings switch stops all reporting from `obs` immediately.
- Browser crash reports are sent by the browser, not by our code, to the endpoint in the
  `Reporting-Endpoints` header. So the switch also sets a first-party preference
  cookie, and the Worker leaves that header out for anyone who has opted out.
- **Global Privacy Control** (the `Sec-GPC` header) is treated as an opt-out.

## Retention

| Data | Kept |
| --- | --- |
| Raw records (D1, R2) | Up to 30 days (`spans` 7 days; other raw tables 30 days) |
| Aggregates (Analytics Engine) | As long as useful; contain no session ids |
| Local development logs | On the developer's machine only, never committed (08) |

## Access

Dashboards and the collector's data are private to the project, even though the repo
is public.

## Multiplayer and accounts (later)

Accounts, player names, world ownership and reports (22) are personal data. They get
their own privacy policy, a way to see and delete your data, and are never mixed into
performance telemetry. Gameplay telemetry stays keyed by random session ids, not
account ids.

## Open choices

**TP1. Ring names in telemetry: decided.** Send the exact shareable world link (ring name
as typed, sector, exact position, heading and time; decision
`2026-12-08-obs-record-semantics`, point 5). No seed-only debug route is needed.

**TP2. Country.** (a) **Store nothing about location.** *Recommended* for now.
(b) Store country only, useful for knowing where to add servers later.

**TP3. Default: decided.** On by default, with a clear first-run notice and an easy
off switch (decision `2026-12-08-telemetry-on-by-default`).
