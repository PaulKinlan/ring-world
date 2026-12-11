# 2026-12-11: no-WebGPU-adapter troubleshooting warning (#4834)

Tool: Claude Code (Fable 5.2), thread "Fix the playtest feedback issues".

Started. Goal: when the renderer cannot get a WebGPU adapter or device, replace the bare red
"The renderer stopped: no WebGPU adapter" banner with a calm panel that says what to do, with
platform tips (Linux hybrid Intel + NVIDIA laptops in particular) and a help page. Paul
(2026-12-11): a warning on how to fix it is enough; no code workaround.
