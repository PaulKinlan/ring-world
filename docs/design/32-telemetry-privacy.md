# 32. Telemetry privacy

Status: **proposal for Paul to edit.** Choices P1 to P3 are open. Builds on the privacy
rules in 08. This is a design, not legal advice: it needs a proper check before public
launch, especially for the EU and UK.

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
| Device class | GPU vendor and tier, core count, browser version | Group results by hardware | Low on its own; kept coarse |
| World address | Ring and position | Reproduce the problem (08) | **Possibly**: see below |
| Gameplay events | Time to first discovery, deaths | Tuning (31, 27) | No |
| Session id | Random, per visit | Group one visit's records | No |

Never collected: names, emails, account ids (single player), precise location, IP
addresses in storage, typed text, screenshots, input recordings, session replay.

## The ring name problem

Ring names are whatever the player typed (07). Someone can name a ring after a person,
a street or a private joke. So the world address, which 08 attaches to every record,
can carry personal text.

Proposal (P1): telemetry carries the **ring seed** (the hash of the name, which is
what generation needs) instead of the name, plus the sector and position. Developers
reproduce a report with a debug route that opens a ring by seed. Generated names (from
"New world" and the universe map) are not personal and can be sent as they are.

## Network data

The serving Worker sees IP addresses, as every server does. The collector does not
store them, and does not derive more than a country from them, if that (P2).

## Scrubbing

- Stack traces are mapped to source in the collector (08), and file paths are
  reduced to repo-relative paths.
- Error messages are passed through a filter that drops anything shaped like a URL
  query string, email address or long free text.
- Browser reports (`ReportingObserver`, `Reporting-Endpoints`) include the page URL,
  which contains the ring name: the collector replaces it with the seed on arrival.

## Turning it off

- The settings switch stops all reporting from `obs` immediately.
- Browser crash reports are sent by the browser, not by our code, to the endpoint in the
  `Reporting-Endpoints` header. So the switch also sets a first-party preference
  cookie, and the Worker leaves that header out for anyone who has opted out.
- **Global Privacy Control** (the `Sec-GPC` header) is treated as an opt-out.

## Retention

| Data | Kept |
| --- | --- |
| Raw records (D1, R2) | 30 days |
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

**P1. Ring names in telemetry.** (a) **Send the seed, not the name.** *Recommended.*
(b) Send the full address and accept the risk.

**P2. Country.** (a) **Store nothing about location.** *Recommended* for now.
(b) Store country only, useful for knowing where to add servers later.

**P3. Default.**
- (a) **On by default, with a clear first-run notice and an easy off switch.**
  *Recommended* as the current plan in 08, subject to the legal check before launch.
- (b) Off until the player opts in: cleanest consent, much less data.
