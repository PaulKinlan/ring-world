// Lightweight resting gate for `?flags=live-presence` (Phase-2 shared-world /w/ presence).
// Loaded lazily inside flag `apply()` so bare `/` (/r/ solo rings) skips `boot.ts` and the
// 141 kB `net` worker host until the user presses Alt+Shift+P or navigates to `/w/<ring>`.
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { isSharedWorldPath, resolveWindowPathname } from '../shared-world/pathname.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import type { LivePresenceController } from './boot.ts';

const HOTKEY_CODE = 'KeyP';

export interface AttachLivePresenceStubOptions {
  readonly mountTrigger?: boolean;
}

export function attachLivePresenceStub(
  app: App,
  opts: AttachLivePresenceStubOptions = {},
): () => void {
  const mountTrigger = opts?.mountTrigger !== false;
  let stopped = false;
  let upgrading = false;
  let ctrl: LivePresenceController | undefined;
  let offRing: (() => void) | undefined;

  const detachStubListeners = () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown, true);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('arcward:open-live-presence', onStubOpenEvent);
    }
    try {
      offRing?.();
    } catch {
      // Ignore ring listener cleanup throws.
    }
    offRing = undefined;
  };

  const upgrade = (startVisible: boolean) => {
    if (stopped || ctrl || upgrading) return;
    upgrading = true;
    detachStubListeners();
    void import('./boot.ts')
      .then(({ attachLivePresence }) => {
        if (stopped) return;
        ctrl = attachLivePresence(
          app,
          startVisible ? { startVisible: true, mountTrigger } : { mountTrigger },
        );
      })
      .catch((err: unknown) => {
        upgrading = false;
        if (!stopped) {
          reportLazyImportError(err, 'live-presence-flag', {
            kind: 'flag.apply',
            flag: 'live-presence',
          });
        }
      });
  };

  function onStubOpenEvent(ev: Event) {
    if (stopped || ctrl || upgrading) return;
    ev.preventDefault?.();
    upgrade(true);
  }

  function onKeyDown(ev: Event) {
    if (stopped || ctrl || upgrading) return;
    const ke = ev as KeyboardEvent;
    const doc = typeof document !== 'undefined' ? document : null;
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      !ke.altKey ||
      !ke.shiftKey ||
      ke.ctrlKey ||
      ke.metaKey ||
      ke.code !== HOTKEY_CODE
    ) {
      return;
    }
    if (isEditableKeyTarget(ke, doc)) return;
    if (hasOpenModalDialog(doc)) return;
    if (isCleanViewActive(doc)) return;
    ke.preventDefault?.();
    upgrade(true);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('arcward:open-live-presence', onStubOpenEvent);
  }

  if (isSharedWorldPath(resolveWindowPathname())) {
    upgrade(false);
  } else {
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', onKeyDown, true);
    }
    if (typeof app.onRingChange === 'function') {
      try {
        offRing = app.onRingChange(() => {
          if (!stopped && isSharedWorldPath(resolveWindowPathname())) {
            upgrade(false);
          }
        });
      } catch {
        offRing = undefined;
      }
    }
  }

  return () => {
    if (stopped) return;
    stopped = true;
    detachStubListeners();
    ctrl?.stop();
    ctrl = undefined;
  };
}
