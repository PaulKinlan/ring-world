# Arcward Curated Player Changelog (`docs/changelog/`)

Player-facing release notes compiled at build time into `/changelog`, `/changelog.xml` (RSS 2.0), and `/changelog.json`.

## File naming

Add **one file per user-facing entry**:

```text
docs/changelog/YYYY-MM-DD-<kebab-slug>.md
```

`README.md` and non-Markdown files are ignored by the changelog compiler.

## Frontmatter schema

Every entry begins with strict YAML frontmatter matching its filename:

```yaml
---
id: 2026-12-12-serene-skies-and-lighter-graphics
date: 2026-12-12
title: "Calmer skies and automatic lighter graphics"
summary: "Default views frame the orbital arch, shifting clouds, and coastline cleanly while keeping extra optical sky effects one click away."
category: visuals
tryUrl: "/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38"
tryLabel: "Stand on the lake overlook"
highlights:
  - "Uncluttered default sky framing the overhead orbital arch"
  - "Fewer optional render passes loaded on initial boot"
  - "Four tuned quality tiers hold smooth 60 fps motion on laptops"
milestone: "M2 / M3"
prs: [5374]
---
```

### Field constraints

| Field | Required | Rules |
| --- | --- | --- |
| `id` | Yes | Lowercase kebab-case (`[a-z0-9-]+`), exact match with filename without `.md`, starts with `date-`. |
| `date` | Yes | Valid UTC calendar date (`YYYY-MM-DD`). |
| `title` | Yes | Plain-English headline, max `90` characters. |
| `summary` | Yes | Concise player summary, max `220` characters. |
| `category` | Yes | One of `world`, `visuals`, `audio`, `performance`, `multiplayer`, `controls`, `accessibility`. |
| `tryUrl` | No | Same-origin allowlisted playable route ONLY (`/`, `/?flags=...`, `/r/...`, `/w/...`, `/day`, `/day/...`, `/bench/phone/`). |
| `tryLabel` | No | Button text when `tryUrl` is set (max `80` chars; defaults to `"Try it in Arcward"`). |
| `highlights` | No | `1` to `4` concise bullets (`<= 120` chars each). |
| `milestone` | No | Optional milestone badge (max `32` chars). |
| `prs` | No | Optional list of positive integer pull request numbers. |

## Writing rubric

- **When to add an entry:** Shipped a player-visible world feature, visual or audio upgrade, control or accessibility improvement, new orbital habitat mode, or measurable player-felt performance win.
- **When NOT to add an entry:** Internal refactors, CI/lint fixes, test-only changes, or developer-only tooling.
- **Voice:** Write for a person exploring the ring in their browser rather than reading git commits. Avoid internal symbol names or raw patch metrics, and pair features with a verified playable `tryUrl` whenever possible.
