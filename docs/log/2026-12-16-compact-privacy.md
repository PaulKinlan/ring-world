# Compact first-run privacy controls (#6893)

Codex web. Open / with a fresh profile and telemetry enabled. The status
heading, collection scope, reload notice, Turn off and Got it remain visible.
The redundant heading and duplicate trigger no longer consume a row while
the card is open. Escape or dismissal restores the persistent Privacy button.
Reopening focuses the first available action. No consent or storage change.

Chromium, Linux, mounted UI at default text size. At 768×432 the panel
changed from 308×266.8 to 308×169.5 CSS pixels (36% less area). At 390×844
it went from 374×210 to 374×145.1 (31% less). Both actions are at least
44 pixels tall and the browser hit test at each centre returns the button.
Run the telemetry-notice panel tests in the UI Node and chromium-isolated
projects. Check Global Privacy Control, blocked storage, Escape and reload.
These are local layout measurements. Live preview inspection remains separate.
