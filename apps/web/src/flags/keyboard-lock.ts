// ?flags=keyboard-lock (#4800): locks Escape while both Fullscreen and Pointer Lock are active
// so a brief Esc tap opens the in-game Options/pause overlay while holding Esc still exits Fullscreen.
// Cold-boot-diet safe: loads `../immersion/keyboard-lock.ts` lazily only when supported AND once
// Fullscreen or Pointer Lock activates (or eagerly when `?flags=keyboard-lock` is explicitly requested).
import { obs } from '@arcward/obs';
import type { KeyboardLockController } from '../immersion/keyboard-lock.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const KEYBOARD_LOCK_FLAG = 'keyboard-lock';

function isExplicitFlag(
  app: { readonly address?: { readonly flags?: readonly string[] } },
  name: string,
): boolean {
  const explicit = app?.address?.flags;
  return Array.isArray(explicit) && explicit.includes(name);
}

const flag: FeatureFlag = {
  name: KEYBOARD_LOCK_FLAG,
  task: 'chrome-capabilities-4800',
  defaultEnabled: true,
  turnsOn:
    'Locks Escape in Fullscreen + Pointer Lock so quick Esc taps open Options without exiting Fullscreen',
  apply(app) {
    let stopped = false;
    let loading = false;
    let ctrl: KeyboardLockController | undefined;
    const doc = typeof document !== 'undefined' ? document : undefined;
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const explicit = isExplicitFlag(app, KEYBOARD_LOCK_FLAG);
    const hasKeyboardApi = Boolean(
      nav && typeof (nav as { keyboard?: { lock?: unknown } }).keyboard?.lock === 'function',
    );

    if (!explicit && !hasKeyboardApi) {
      return undefined;
    }

    const detachWake = (): void => {
      if (!doc || typeof doc.removeEventListener !== 'function') return;
      try {
        doc.removeEventListener('fullscreenchange', onWake);
        doc.removeEventListener('pointerlockchange', onWake);
      } catch {
        // Ignore teardown errors on mocked documents.
      }
    };

    const load = (): void => {
      if (stopped || loading || ctrl) return;
      loading = true;
      detachWake();
      mountLazyFlag(
        () => import('../immersion/keyboard-lock.ts'),
        ({ attachKeyboardLock }) => {
          loading = false;
          if (stopped) return;
          const next = attachKeyboardLock(app);
          if (stopped) {
            next.stop();
            return;
          }
          ctrl = next;
        },
        {
          isStopped: () => stopped,
          onError: (err) => {
            loading = false;
            if (!stopped) obs.error(err, { kind: 'keyboard-lock.load' });
          },
          ...(explicit ? { priority: 'high' as const } : {}),
        },
      );
    };

    const onWake = (): void => {
      if (!stopped && (doc?.fullscreenElement != null || doc?.pointerLockElement != null)) {
        load();
      }
    };

    if (explicit || doc?.fullscreenElement != null || doc?.pointerLockElement != null) {
      load();
    } else if (doc && typeof doc.addEventListener === 'function') {
      try {
        doc.addEventListener('fullscreenchange', onWake);
        doc.addEventListener('pointerlockchange', onWake);
      } catch {
        // Ignore restricted document hosts.
      }
    }

    return () => {
      stopped = true;
      detachWake();
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;
