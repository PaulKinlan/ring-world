# Compact first-run privacy controls (#6893)

Main now has separate first-run and expanded disclosures. Preserve its
collection scope, scrolling, keyboard focus on the expanded status and
persistent Privacy button. Associate the telemetry action with both the
current status and reload consequence. No consent or storage change.

The mounted Chromium test checks a compact card at 768×432 and 390×844,
a height of at most 172 px, two actions at least 44 px high and pointer
hit tests at their centres. At 200% text size the opt-out remains reachable.
Reopening shows the full explanation including crash reporting and the
world link. The telemetry-notice suites passed all ten tests locally.
