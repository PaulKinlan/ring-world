# Sidekick context card (#4872)

[fleet sidekick-map openai-codex/gpt-6.3-astra]

Design 39 §§4,9 and 40 A1.1–2: accept only small typed projections, not
serialized snapshots. Keep aliases local to one session and give bound refs
priority over optional radar detail. No model or boot path in this task.

Ran the builder directly under Node with the test fixtures. One target and
one explorer produced 128 ASCII characters; six feature bindings, dig held
and 64 contacts produced 893 (nearest 12 retained). At two characters per
estimated token that is 64 and 447 tokens, not model tokenizer counts. The
builder stops adding radar lines at 1,200 characters. The four Node tests
passed after first failing on the missing module. Browser verification is
unconfirmed: the isolated Chromium gate timed out under VM load.
