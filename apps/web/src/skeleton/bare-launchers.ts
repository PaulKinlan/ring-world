// Bare-`/` lazy feature launchers (Items #3 Autopilot, #6 Flying Craft, #7 Dig/Draw/Build):
// Enhances the existing `@arcward/ui` Movement/Fly bar (`.aw-panel.aw-p-mode`) and Tool Dock
// (`.aw-panel.aw-p-tool-dock`) on bare `/` with crisp 1-click launchers that dynamically
// `import(...)` heavy feature modules ONLY on click — keeping cold-boot bundle diet (`bundle-diet.test.ts`),
// 0-px HUD overlap (`1440×900` + mobile), 4-selector Clean View, and forced-colors hygiene intact.
import type { App } from '../app.ts';
import { createBareRootLaunchersController } from './bare-launchers/controller.ts';
import type {
  AttachBareRootLaunchersOptions,
  BareLaunchersController,
} from './bare-launchers/types.ts';

export {
  type AttachBareRootLaunchersOptions,
  BARE_ROOT_LAZY_WORKER_FLAGS,
  BARE_TOOL_HINTS,
  type BareAutopilotQuickMode,
  type BareLauncherId,
  type BareLauncherLoaders,
  type BareLaunchersController,
  type BareRenderPortToken,
  type BareSimPortToken,
  type LaunchOptions,
} from './bare-launchers/types.ts';

export const BARE_LAUNCHER_STYLE_ID = 'aw-bare-launchers-style';

export const BARE_LAUNCHER_CSS = `
.aw-panel.aw-p-tool-dock:has(.aw-bare-dock-strip) {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 5px;
  max-width: min(360px, calc(100vw - 24px));
}
.aw-bare-dock-strip {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}
.aw-bare-dock-hint {
  flex: 1 0 100%;
  box-sizing: border-box;
  margin: 2px 0 0;
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid #486285;
  background: rgba(13, 19, 32, 0.92);
  color: #e6f0ff;
  font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  text-align: end;
  overflow-wrap: anywhere;
}
.aw-bare-craft-bar {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid rgba(147, 229, 255, 0.34);
  background: rgba(11, 18, 32, 0.9);
  color: #f0f6fc;
}
.aw-bare-craft-row,
.aw-bare-pilot-radios {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.aw-bare-craft-meta {
  font: 500 11.5px/1.3 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #c2d4ea;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.aw-bare-craft-hint,
.aw-bare-pilot-hint {
  margin: 0;
  font: 500 11.5px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #c9daf0;
  overflow-wrap: anywhere;
}
.aw-ui button.aw-bare-btn,
button.aw-bare-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.45);
  background: #101828;
  color: #f4f7fc;
  font: 600 12.5px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-ui button.aw-bare-btn:hover:not(:disabled),
button.aw-bare-btn:hover:not(:disabled) {
  background: #1a2740;
  border-color: #93e5ff;
}
.aw-ui button.aw-bare-btn[aria-pressed="true"],
button.aw-bare-btn[aria-pressed="true"],
.aw-ui button.aw-bare-btn[aria-checked="true"],
button.aw-bare-btn[aria-checked="true"] {
  /* The same amber as every other selected or switched-on control (#4828). */
  background: rgb(255 200 114 / 0.24);
  border-color: #ffc872;
  color: #f8fafc;
}
.aw-ui button.aw-bare-btn:disabled,
button.aw-bare-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
.aw-ui button.aw-bare-btn:focus-visible,
button.aw-bare-btn:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
.aw-bare-dock-strip[hidden],
.aw-bare-dock-hint[hidden],
.aw-bare-craft-bar[hidden],
.aw-bare-pilot-hint[hidden],
html.aw-clean .aw-bare-dock-strip,
body.aw-clean .aw-bare-dock-strip,
body:has(.aw-ui.aw-clean) .aw-bare-dock-strip,
.aw-ui.aw-clean .aw-bare-dock-strip,
.aw-clean .aw-bare-dock-strip,
html.aw-clean .aw-bare-dock-hint,
body.aw-clean .aw-bare-dock-hint,
body:has(.aw-ui.aw-clean) .aw-bare-dock-hint,
.aw-ui.aw-clean .aw-bare-dock-hint,
.aw-clean .aw-bare-dock-hint,
html.aw-clean .aw-bare-craft-bar,
body.aw-clean .aw-bare-craft-bar,
body:has(.aw-ui.aw-clean) .aw-bare-craft-bar,
.aw-ui.aw-clean .aw-bare-craft-bar,
.aw-clean .aw-bare-craft-bar,
html.aw-clean .aw-bare-autopilot-group,
body.aw-clean .aw-bare-autopilot-group,
body:has(.aw-ui.aw-clean) .aw-bare-autopilot-group,
.aw-ui.aw-clean .aw-bare-autopilot-group,
.aw-clean .aw-bare-autopilot-group {
  display: none;
}
@media (max-width: 600px) {
  .aw-ui button.aw-bare-btn,
  button.aw-bare-btn {
    min-height: 36px;
  }
}
@media (pointer: coarse) {
  .aw-ui button.aw-bare-btn,
  button.aw-bare-btn {
    min-height: 44px;
    min-width: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-bare-btn,
  .aw-bare-craft-bar,
  .aw-bare-dock-hint {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-bare-craft-bar,
  .aw-bare-dock-hint {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-bare-craft-meta,
  .aw-bare-craft-hint,
  .aw-bare-pilot-hint {
    color: CanvasText;
  }
  .aw-ui button.aw-bare-btn,
  .aw-ui button.aw-bare-btn:hover:not(:disabled),
  button.aw-bare-btn,
  button.aw-bare-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-bare-btn[aria-pressed="true"],
  .aw-ui button.aw-bare-btn[aria-pressed="true"]:hover:not(:disabled),
  button.aw-bare-btn[aria-pressed="true"],
  button.aw-bare-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-bare-btn[aria-checked="true"],
  .aw-ui button.aw-bare-btn[aria-checked="true"]:hover:not(:disabled),
  button.aw-bare-btn[aria-checked="true"],
  button.aw-bare-btn[aria-checked="true"]:hover:not(:disabled) {
    background: Highlight;
    color: HighlightText;
    border: 2px solid Highlight;
  }
  .aw-ui button.aw-bare-btn:disabled,
  button.aw-bare-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-bare-btn:focus-visible,
  button.aw-bare-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireBareLauncherStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(BARE_LAUNCHER_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = BARE_LAUNCHER_STYLE_ID;
  style.textContent = BARE_LAUNCHER_CSS;
  host.append(style);
}

function releaseBareLauncherStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(BARE_LAUNCHER_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

/**
 * Attaches bare-`/` lazy launchers into the live `@arcward/ui` Movement/Fly panel and Tool Dock.
 * Loads zero heavy feature modules until the user clicks a launcher or invokes `launch(id)`.
 */
export function attachBareRootLaunchers(
  app: App,
  opts: AttachBareRootLaunchersOptions = {},
): BareLaunchersController {
  return createBareRootLaunchersController(app, opts, {
    acquireStyle: acquireBareLauncherStyle,
    releaseStyle: releaseBareLauncherStyle,
  });
}
