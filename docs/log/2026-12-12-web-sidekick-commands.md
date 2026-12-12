# No-model sidekick commands (#4873)

Staging the seven fixed commands and synchronous recall controls inside the flag-only sidekick module (design 39 §§3, 5). #4881 owns mounting and session state. No main-entry changes. `mountSidekickCommands` takes the panel root, flags, owner and sidekick, a command ID source, the last confirmed edit lookup and a synchronous sim sender. Call `handle` before planning and consume matches, including undo when there is no prior edit. The HUD can call `recall` directly. Fixed local defaults are 3 m follow distance, 3 m flatten radius and 2 m dig depth; sim owns validation and edits.

Focused tests cover whole phrases, misfires, owner-bound dispatch, the off flag, shortcut guards and cleanup. A separate 360 px Chromium fixture recorded four callbacks from touch, Enter, Space and Alt+Shift+End (screenshot `/tmp/4873-whistle.png`). No live session or GPU pass here: the flag entry and world selection belong to #4881.
