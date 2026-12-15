// Lightweight Shift+F & Tool Dock open listener for `?flags=flag-hub` (#6564).
// Loaded inside `boot-features` on bare `/` so `flag-hub/boot.ts` and `panels/flag-hub/panel.ts`
// stay off the initial boot chunk until the user explicitly opens the Flag Hub.
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import type { FlagHubController } from './boot.ts';

const OPEN_FLAG_HUB_EVENT = 'arcward:open-flag-hub';
const FLAG_HUB_KEY = 'KeyF';
const NO_ACTIVE_DOC = { activeElement: null } as unknown as Document;

function safeCall(fn: () => void): void {
  try {
    fn();
  } catch {
    // Isolate listener/teardown errors on minimal stub hosts.
  }
}

function isCleanView(doc: Document): boolean {
  if (isCleanViewActive(doc)) return true;
  if (doc.body?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-clean') != null || doc.querySelector('.aw-ui[hidden]') != null) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

function isEditableEvent(ev: KeyboardEvent, doc: Document): boolean {
  let composedFirst: EventTarget | null = null;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path) && path.length > 0) composedFirst = path[0] ?? null;
    } catch {
      composedFirst = null;
    }
  }
  return (
    isEditableKeyTarget(ev.target, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(composedFirst, NO_ACTIVE_DOC) ||
    isEditableKeyTarget(doc.activeElement, NO_ACTIVE_DOC)
  );
}

export function attachFlagHubStub(app: App): () => void {
  let stopped = false;
  let upgrading = false;
  let ctrl: FlagHubController | null = null;

  const detachListeners = () => {
    if (typeof window !== 'undefined') {
      safeCall(() => window.removeEventListener('keydown', onKeyDown, true));
    }
    if (typeof document !== 'undefined') {
      safeCall(() => document.removeEventListener(OPEN_FLAG_HUB_EVENT, onOpenEvent));
    }
  };

  const attachListeners = () => {
    if (typeof window !== 'undefined') {
      safeCall(() => window.addEventListener('keydown', onKeyDown, true));
    }
    if (typeof document !== 'undefined') {
      safeCall(() => document.addEventListener(OPEN_FLAG_HUB_EVENT, onOpenEvent));
    }
  };

  const upgrade = () => {
    if (stopped || ctrl || upgrading) return;
    upgrading = true;
    detachListeners();
    void import('./boot.ts')
      .then(({ attachFlagHub }) => {
        if (stopped) return;
        const mounted = attachFlagHub(app, { showTrigger: false });
        ctrl = mounted;
        mounted.setOpen(true);
      })
      .catch((err: unknown) => {
        upgrading = false;
        if (!stopped) {
          attachListeners();
          reportLazyImportError(err, 'flag-hub-flag');
        }
      });
  };

  function onOpenEvent(ev: Event) {
    if (stopped || ctrl || upgrading) return;
    ev.preventDefault?.();
    upgrade();
  }

  function onKeyDown(ev: Event) {
    if (stopped || ctrl || upgrading) return;
    const ke = ev as KeyboardEvent;
    const doc = typeof document !== 'undefined' ? document : null;
    if (
      !doc ||
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      !ke.shiftKey ||
      ke.ctrlKey ||
      ke.metaKey ||
      ke.altKey ||
      ke.code !== FLAG_HUB_KEY
    ) {
      return;
    }
    if (isEditableEvent(ke, doc) || hasOpenModalDialog(doc) || isCleanView(doc)) return;
    ke.preventDefault?.();
    upgrade();
  }

  attachListeners();

  return () => {
    if (stopped) return;
    stopped = true;
    detachListeners();
    ctrl?.stop();
    ctrl = null;
  };
}
