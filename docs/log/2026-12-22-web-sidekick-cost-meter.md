# Hosted job cost meter (#7202)

Fleet implementer. Added the flagged card and panel display and wish-box warm client for design 77 in `apps/web/src/sidekick/cost/`. The collector counts cache hits inside input tokens, charges warms against the same cap and returns integer millionths of USD. Display its snapshots, not a running sum: concurrent reservations can settle downward. Expire the panel line at UTC midnight.

Wrote Chromium tests first for the hosted stream, local and disabled paths, delayed cards and warm requests. Added UTC rollover coverage. No billing or provider call is needed to test; the fixtures use the collector receipt shape.

Production mounting belongs to #7205. Pass `renderCost` into the card details hook requested in #7481, call `onWishOpen(hosted)` on open, feed `steps(job, response.body, signal)` to the step consumer for hosted builds only, and dispose the meter with its owner session. The job list has no public card lookup; matching by request text or list order would misattribute costs.
