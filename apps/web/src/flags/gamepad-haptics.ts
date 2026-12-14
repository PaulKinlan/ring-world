// ?flags=gamepad-haptics (#4800): subtle dual-rumble tactile feedback on craft boost, touchdown,
// thermal updrafts, and digging, honoring Reduced Motion and Options toggles.
// Cold-boot-diet safe: zero heavy static imports; waits for a connected gamepad unless explicit.
import { obs } from '@arcward/obs';
import type { GamepadHapticsController } from '../immersion/gamepad-haptics.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const GAMEPAD_HAPTICS_FLAG = 'gamepad-haptics';

function isExplicitFlag(
  app: { readonly address?: { readonly flags?: readonly string[] } },
  name: string,
): boolean {
  const explicit = app?.address?.flags;
  return Array.isArray(explicit) && explicit.includes(name);
}

function hasAnyConnectedPad(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') {
    return false;
  }
  try {
    const pads = navigator.getGamepads();
    if (!pads) return false;
    for (let i = 0; i < pads.length; i += 1) {
      if (pads[i]?.connected) return true;
    }
    return false;
  } catch {
    return false;
  }
}

const flag: FeatureFlag = {
  name: GAMEPAD_HAPTICS_FLAG,
  task: 'chrome-capabilities-4800',
  defaultEnabled: true,
  turnsOn:
    'Subtle Gamepad dual-rumble feedback for craft boost, touchdown, thermal updrafts & digging',
  apply(app) {
    let stopped = false;
    let loading = false;
    let ctrl: GamepadHapticsController | undefined;
    const win = typeof window !== 'undefined' ? window : undefined;

    const detachPadWake = (): void => {
      if (!win || typeof win.removeEventListener !== 'function') return;
      try {
        win.removeEventListener('gamepadconnected', load);
      } catch {
        // Ignore teardown errors on mocked windows.
      }
    };

    const explicit = isExplicitFlag(app, GAMEPAD_HAPTICS_FLAG);

    const load = (): void => {
      if (stopped || loading || ctrl) return;
      loading = true;
      detachPadWake();
      mountLazyFlag(
        () => import('../immersion/gamepad-haptics.ts'),
        ({ attachGamepadHaptics }) => {
          loading = false;
          if (stopped) return;
          const next = attachGamepadHaptics(app);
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
            if (!stopped) obs.error(err, { kind: 'gamepad-haptics.load' });
          },
          ...(explicit ? { priority: 'high' as const } : {}),
        },
      );
    };

    if (explicit || hasAnyConnectedPad()) {
      load();
    } else if (win && typeof win.addEventListener === 'function') {
      try {
        win.addEventListener('gamepadconnected', load);
      } catch {
        // Ignore restricted window hosts.
      }
    }

    return () => {
      stopped = true;
      detachPadWake();
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;
