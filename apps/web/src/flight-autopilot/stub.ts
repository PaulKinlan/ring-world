// Lightweight resting launcher pill & Alt+Shift+= listener for `?flags=flight-autopilot` (#331, #4765).
// Loaded lazily inside flag `apply()` so bare `/` cold boot skips `@arcward/sim` and `@arcward/worldgen`.
import type { App } from '../app.ts';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  localizeShortcutLabel,
} from '../keyboard-guards.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import type { FlightAutopilotController } from './boot.ts';

const HOTKEY_CODE = 'Equal';
const HOTKEY_LABEL = 'Alt+Shift+=';
const STUB_STYLE_ID = 'aw-flight-autopilot-stub-style';

const STUB_CSS = `
.aw-fa-host {
  position: fixed;
  left: 14px;
  top: 374px;
  z-index: 15;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #f0f6fc;
}
@media (max-height: 560px), (max-width: 600px) {
  .aw-fa-host {
    top: clamp(110px, 38dvh, 374px);
    max-width: calc(100vw - 28px);
    flex-wrap: wrap;
  }
}
html.aw-clean .aw-fa-host,
body.aw-clean .aw-fa-host,
.aw-clean .aw-fa-host,
body:has(.aw-ui.aw-clean) .aw-fa-host,
.aw-ui.aw-clean .aw-fa-host {
  display: none;
}
.aw-fa-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.45);
  background: rgba(11, 18, 32, 0.92);
  color: #f0f6fc;
  font: 600 13px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.42);
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-fa-pill:hover {
  background: rgba(24, 42, 74, 0.96);
  border-color: rgba(125, 211, 252, 0.85);
}
.aw-fa-pill:focus-visible {
  outline: 2px solid #7ee7ff;
  outline-offset: 2px;
}
.aw-fa-kbd {
  font: 600 11px/1 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(125, 211, 252, 0.35);
  border-radius: 5px;
  padding: 2px 5px;
}
@media (forced-colors: active) {
  .aw-fa-pill,
  .aw-fa-pill:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-fa-kbd {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-fa-pill:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

function shouldHandleStubToggle(ev: KeyboardEvent, doc: Document): boolean {
  if (!ev || !doc) return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey || ev.code !== HOTKEY_CODE) {
    return false;
  }
  if (isEditableKeyTarget(ev, doc)) return false;
  if (hasOpenModalDialog(doc)) return false;
  if (isCleanViewActive(doc)) return false;
  return true;
}

export interface AttachFlightAutopilotStubOptions {
  readonly mountTrigger?: boolean;
}

/** Attaches resting Autopilot pill and loads full `boot.ts` + `@arcward/sim` on first open. */
export function attachFlightAutopilotStub(
  app: App,
  opts: AttachFlightAutopilotStubOptions = {},
): () => void {
  const mountTrigger = opts?.mountTrigger !== false;
  let stopped = false;
  let loading = false;
  let ctrl: FlightAutopilotController | null = null;
  const doc = typeof document !== 'undefined' ? document : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;

  let stubHost: HTMLDivElement | null = null;
  let stubPill: HTMLButtonElement | null = null;
  let stubStyle: HTMLStyleElement | null = null;

  const cleanupStub = (): void => {
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('keydown', onStubKeyDown as EventListener, true);
    }
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('arcward:open-flight-autopilot', onStubOpenEvent);
    }
    stubHost?.remove?.();
    stubHost = null;
    stubPill = null;
    stubStyle?.remove?.();
    stubStyle = null;
  };

  const activate = (requestedMode?: string): void => {
    if (stopped || loading || ctrl) return;
    loading = true;
    if (stubPill) stubPill.disabled = true;
    void import('./boot.ts')
      .then(({ attachFlightAutopilot }) => {
        loading = false;
        cleanupStub();
        if (stopped) return;
        ctrl = attachFlightAutopilot(app, { mountTrigger });
        if (requestedMode === 'cruise') {
          ctrl.setPreset('scenic');
        } else if (requestedMode === 'tour') {
          ctrl.startScenicCircuit();
        } else if (requestedMode === 'terrain-follow') {
          ctrl.setContourFollow(true);
          ctrl.setPreset('low-skim');
        } else if (requestedMode === 'orbital-climb') {
          ctrl.startOrbitalClimb();
        } else {
          ctrl.setOpen(true);
        }
      })
      .catch((err: unknown) => {
        loading = false;
        if (stubPill && !stopped) stubPill.disabled = false;
        reportLazyImportError(err, 'flight-autopilot-flag');
      });
  };

  const onStubKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (!shouldHandleStubToggle(ev, doc)) return;
    ev.preventDefault();
    activate();
  };

  const onStubOpenEvent = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    const detail = (ev as CustomEvent<{ mode?: unknown } | undefined>).detail;
    const mode = detail && typeof detail === 'object' ? detail.mode : undefined;
    activate(typeof mode === 'string' ? mode : undefined);
  };

  if (mountTrigger && doc?.body && typeof doc.createElement === 'function') {
    if (doc.head && !doc.getElementById?.(STUB_STYLE_ID)) {
      stubStyle = doc.createElement('style');
      stubStyle.id = STUB_STYLE_ID;
      stubStyle.textContent = STUB_CSS;
      doc.head.appendChild(stubStyle);
    }
    const host = doc.createElement('div');
    host.className = 'aw-fa-host';
    host.dataset.flag = 'flight-autopilot';

    const pill = doc.createElement('button');
    pill.type = 'button';
    pill.className = 'aw-fa-pill';
    pill.dataset.active = 'false';
    pill.setAttribute('aria-haspopup', 'dialog');
    pill.setAttribute('aria-expanded', 'false');
    const shortcutLabel = localizeShortcutLabel(HOTKEY_LABEL, doc.defaultView?.navigator);
    pill.setAttribute('aria-keyshortcuts', HOTKEY_LABEL);
    pill.setAttribute('aria-label', `Flight Autopilot: Off (${shortcutLabel})`);

    const label = doc.createElement('span');
    label.textContent = 'Autopilot · Off';
    const kbd = doc.createElement('span');
    kbd.className = 'aw-fa-kbd';
    kbd.textContent = shortcutLabel;
    pill.append(label, kbd);
    pill.addEventListener('click', () => activate());

    host.appendChild(pill);
    doc.body.appendChild(host);
    stubHost = host;
    stubPill = pill;
  }

  win?.addEventListener?.('keydown', onStubKeyDown as EventListener, true);
  doc?.addEventListener?.('arcward:open-flight-autopilot', onStubOpenEvent);

  return () => {
    stopped = true;
    cleanupStub();
    ctrl?.stop();
    ctrl = null;
  };
}
