# Flight controls and keyboard hints (#6890, #6891, #6895)

On a fresh desktop game press F, then Page Up twice to cross a region at 1 km/s.
Page Down divides the requested speed by ten. Home returns to 10 m/s.
On compact Apple keyboards use Fn with up, down and left. Keep moving with W.
The speed buttons and these keys share one path, including the relative
four-notch adjustment after scrolling. A repeated keydown never adds a decade.
The existing brackets, minus, equals and wheel still give fine control.

Hold Option or Alt for 240 ms to inspect the current mode without moving focus.
Release before entering a command. Input capture still owns pointer release.
Check that a quick chord, blur, focus change and key release dismiss hints.
G cycles available craft. The number row belongs to tour presets.
The adaptive Controls guide resolves custom speed labels. The small HUD lists
defaults. Help retains the walk glider instructions.

Local checks include the mode and Help Chromium suites, their Node tests and
the adaptive Controls Node suite. Use Low and High, inspect at 768×432 and
check a keyboard-only return to walking. No new assets or simulation changes.

After integrating the shared catalog, test the three travel keys in Fly and
check that a custom Page Up speed binding raises a conflict. On a shared
390×844 arrival the mode panel could cover both Hide me and AI Visible.
The regression forces the mode panel to 160 px high. The collapsed presence
controls now wrap in the left column, leaving an open drawer unconstrained.
The Chromium overlap and centre hit tests failed before and passed after.

## Startup budget

The optional Alt/Option listener and strip styles load asynchronously when the
mode panel mounts. Flight keys work immediately. A hold before the optional
module loads needs a release and another press. Panel teardown guards against
late attachment. The production onboarding chunk measured 47,963 bytes with
the repo gzip metric (limit 48,000). UI typecheck and all ten mode Chromium
tests passed. The web Node gate also requires the generator fix in #7153.
