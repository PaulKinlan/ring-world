# Trio render bridge readiness (#5338)

Codex GPT-6.3 Astra. The test waited for three ring listeners, but artifact
boot and render-sync mount independently alongside hearth and glitter. A late
render-sync misses the injected event. Even if subscribed, it can receive a
replacement snapshot when artifact storage finishes loading. Wait for all four
subscriptions and both initial panel snapshots before injecting the chime.
No application changes, timeout increases or assertion changes.

With an 800 ms delay temporarily inserted before the render-sync import,
Chromium isolated reproduced the original line 180 timeout (4,774 ms) and
passed with the new readiness gate (853 ms). Removed the delay and ran the
file in Chromium isolated (776 ms) and copy (809 ms); both passed. The
latest-main affected check and independent review are tracked on PR #5339.
