// Lightweight Shift+P listener for `?flags=photo-mode` (#4765).
// Loaded lazily inside flag `apply()` so bare `/` skips `boot.ts` + `ui.ts` + `postcard.ts`
// (37.8 kB raw / 13.7 kB gz) until the user opens Photo Mode via Shift+P.
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import type { PhotoModeController } from './boot.ts';

const PHOTO_MODE_KEY = 'KeyP';

export function attachPhotoModeStub(app: App): () => void {
  let stopped = false;
  let upgrading = false;
  let ctrl: PhotoModeController | null = null;

  const detachKeyListener = () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown);
    }
  };

  const upgrade = () => {
    if (stopped || ctrl || upgrading) return;
    upgrading = true;
    detachKeyListener();
    void import('./boot.ts')
      .then(({ attachPhotoMode }) => {
        if (stopped) return;
        const mounted = attachPhotoMode(app);
        ctrl = mounted;
        mounted.setActive(true);
      })
      .catch((err: unknown) => {
        upgrading = false;
        if (typeof window !== 'undefined' && !stopped) {
          window.addEventListener('keydown', onKeyDown);
        }
        if (!stopped) {
          reportLazyImportError(err, 'photo-mode-flag');
        }
      });
  };

  function onKeyDown(ev: Event) {
    if (stopped || ctrl || upgrading) return;
    const ke = ev as KeyboardEvent;
    const doc = typeof document !== 'undefined' ? document : null;
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      !ke.shiftKey ||
      ke.ctrlKey ||
      ke.metaKey ||
      ke.altKey ||
      ke.code !== PHOTO_MODE_KEY
    ) {
      return;
    }
    if (isCleanViewActive(doc)) return;
    if (isEditableKeyTarget(ke, doc)) return;
    if (hasOpenModalDialog(doc)) return;
    ke.preventDefault?.();
    upgrade();
  }

  // Not in the capture phase: the player's own controls get the key first (`input-boot.ts`).
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown);
  }

  return () => {
    if (stopped) return;
    stopped = true;
    detachKeyListener();
    ctrl?.stop();
    ctrl = null;
  };
}
