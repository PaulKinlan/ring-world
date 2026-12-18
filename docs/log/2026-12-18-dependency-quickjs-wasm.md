# QuickJS for the layout worker (#7193)

Fleet implementer. Design 77 §6 requires an isolated JavaScript interpreter under a CSP
that allows Wasm but forbids host eval. A worker alone does not supply that interpreter,
and implementing one is not a small helper. This dependency PR leaves all imports and
sandbox integration to #7196.
