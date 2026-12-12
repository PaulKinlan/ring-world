// Lightweight resting pill & Alt+Shift+5 listener for `?flags=ring-minimap` (#3377, #4765).
// Loaded lazily inside flag `apply()` so bare `/` cold boot skips `@arcward/worldgen` and SVG diagram code until clicked or hotkeyed.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  localizeShortcutLabel,
} from '../keyboard-guards.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import type { RingMinimapController } from './boot.ts';

const HOTKEY_LABEL = 'Alt+Shift+5';
const CARD_ID = 'aw-ring-minimap-card';
const STUB_STYLE_ID = 'aw-ring-minimap-stub-style';

const STUB_CSS = `
.aw-rm-root {
  position: fixed;
  top: 112px;
  right: 372px;
  z-index: 15;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  box-sizing: border-box;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-rm-root {
  top: 156px;
}
.aw-rm-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.4);
  background: rgba(10, 16, 24, 0.9);
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
}
.aw-rm-trigger:hover,
.aw-rm-trigger:focus-visible {
  background: rgba(24, 38, 56, 0.96);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
@media (max-width: 980px) {
  .aw-rm-root {
    top: 60px;
    right: 12px;
  }
  :where(body:has(.aw-p-help:not([hidden]))) .aw-rm-root,
  :where(body:has(.aw-oneill-pill:not([hidden]))) .aw-rm-root,
  :where(body:has(.aw-first-light:not([hidden]))) .aw-rm-root {
    top: 108px;
  }
  :where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-rm-root {
    top: 152px;
  }
  :where(body:has(.aw-p-options:not([hidden]))) .aw-rm-root {
    top: 156px;
  }
  :where(body:has(.aw-p-tool-dock:not([hidden]))) .aw-rm-root {
    top: 204px;
  }
}
@media (max-width: 600px) {
  .aw-rm-root {
    left: 12px;
    right: 12px;
    max-width: calc(100dvw - 24px);
  }
}
html.aw-clean .aw-rm-root,
body.aw-clean .aw-rm-root,
.aw-ui.aw-clean .aw-rm-root,
body:has(.aw-ui.aw-clean) .aw-rm-root,
.aw-clean .aw-rm-root {
  display: none;
}
@media (forced-colors: active) {
  .aw-rm-trigger,
  .aw-rm-trigger:hover {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-rm-trigger:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

function shouldIgnoreStubHotkey(ev: KeyboardEvent, doc: Document): boolean {
  if (!ev || !doc) return true;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== 'Digit5') return true;
  if (isEditableKeyTarget(ev, doc)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (isCleanViewActive(doc)) return true;
  return false;
}

export interface AttachRingMinimapStubOptions {
  readonly mountTrigger?: boolean;
}

/** Attaches resting Ring Map launcher pill and upgrades to full `boot.ts` on first open. */
export function attachRingMinimapStub(
  app: App,
  opts: AttachRingMinimapStubOptions = {},
): () => void {
  const mountTrigger = opts?.mountTrigger !== false;
  let stopped = false;
  let loading = false;
  let ctrl: RingMinimapController | null = null;
  const doc = typeof document !== 'undefined' ? document : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;

  let stubRoot: HTMLDivElement | null = null;
  let stubTrigger: HTMLButtonElement | null = null;
  let stubStyle: HTMLStyleElement | null = null;

  const cleanupStub = (): void => {
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('keydown', onStubKeyDown as EventListener, true);
    }
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('arcward:open-ring-minimap', onStubOpenEvent);
    }
    stubRoot?.remove?.();
    stubRoot = null;
    stubTrigger = null;
    stubStyle?.remove?.();
    stubStyle = null;
  };

  const activate = (): void => {
    if (stopped || loading || ctrl) return;
    loading = true;
    if (stubTrigger) stubTrigger.disabled = true;
    void import('./boot.ts')
      .then(({ attachRingMinimap }) => {
        loading = false;
        cleanupStub();
        if (stopped) return;
        ctrl = attachRingMinimap(app, { startOpen: true, mountTrigger });
      })
      .catch((err: unknown) => {
        loading = false;
        if (stubTrigger && !stopped) stubTrigger.disabled = false;
        reportLazyImportError(err, 'ring-minimap-flag');
      });
  };

  const onStubKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (shouldIgnoreStubHotkey(ev, doc)) return;
    ev.preventDefault();
    activate();
  };

  const onStubOpenEvent = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    activate();
  };

  if (mountTrigger && doc?.body && typeof doc.createElement === 'function') {
    if (doc.head && !doc.getElementById?.(STUB_STYLE_ID)) {
      stubStyle = doc.createElement('style');
      stubStyle.id = STUB_STYLE_ID;
      stubStyle.textContent = STUB_CSS;
      doc.head.appendChild(stubStyle);
    }
    const root = doc.createElement('div');
    root.className = 'aw-rm-root';
    root.dataset.panel = 'ring-minimap';

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aw-rm-trigger';
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', CARD_ID);
    trigger.setAttribute('aria-keyshortcuts', HOTKEY_LABEL);
    trigger.textContent = `Ring Map · ${localizeShortcutLabel(HOTKEY_LABEL, doc.defaultView?.navigator)}`;
    trigger.addEventListener('click', activate);
    root.appendChild(trigger);
    doc.body.appendChild(root);
    stubRoot = root;
    stubTrigger = trigger;
  }

  win?.addEventListener?.('keydown', onStubKeyDown as EventListener, true);
  doc?.addEventListener?.('arcward:open-ring-minimap', onStubOpenEvent);

  return () => {
    if (stopped) return;
    stopped = true;
    cleanupStub();
    try {
      ctrl?.stop();
    } catch (err) {
      obs.error(err, { source: 'ring-minimap-flag.stop' });
    }
    ctrl = null;
  };
}
