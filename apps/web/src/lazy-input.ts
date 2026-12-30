// Deferred `@arcward/input` loader for `apps/web/src/app.ts` (`#5374`): starts fetching
// `input-boot.ts` during boot while buffering early held keys and click-to-lock intent
// until `startInput` attaches, keeping `capture.ts` and `wheel.ts` off bare `/` preloads.
import type { InputHandle, InputOptions } from '@arcward/input';

/** Remember play across deferred input loading and staggered page flag mounts. */
export function trackPlay() {
  let acted = false;
  const win = globalThis.window;
  function stop() {
    win?.removeEventListener?.('keydown', onInput, true);
    win?.removeEventListener?.('pointerdown', onInput, true);
  }
  function onInput(e: Event) {
    // Opening the game on a phone is not yet play.
    if ((e.target as Element | null)?.closest?.('.aw-mobile-start')) return;
    acted = true;
    stop();
  }
  win?.addEventListener?.('keydown', onInput, true);
  win?.addEventListener?.('pointerdown', onInput, true);
  return { hasActed: () => acted, stop };
}

interface LazyInputParams {
  readonly canvas: HTMLCanvasElement;
  readonly buffer: ArrayBuffer | SharedArrayBuffer;
  readonly onPublish?: () => void;
  readonly inputOptions?: Partial<Omit<InputOptions, 'onPublish'>>;
  readonly isStopped: () => boolean;
  readonly onInput: (input: InputHandle | undefined) => void;
  readonly onError: (err: unknown) => void;
}

interface LazyInputControl {
  readonly ready: Promise<void>;
  stop(): void;
}

interface EarlyWindowLike {
  addEventListener?: (type: string, fn: (ev: Event) => void) => void;
  removeEventListener?: (type: string, fn: (ev: Event) => void) => void;
  dispatchEvent?: (ev: Event) => boolean;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const t = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!t) return false;
  return Boolean(
    t.isContentEditable ||
      t.tagName === 'INPUT' ||
      t.tagName === 'TEXTAREA' ||
      t.tagName === 'SELECT',
  );
}

/** Starts loading `@arcward/input` via `input-boot.ts` and preserves early key/click intent. */
export function attachLazyInput(params: LazyInputParams): LazyInputControl {
  let activeInput: InputHandle | undefined;
  let earlyPointerId = -1;
  let earlyStartX = 0;
  let earlyStartY = 0;
  let earlyMoved = false;
  const pendingKeys = new Map<string, KeyboardEvent>();
  const win = (globalThis as { window?: EarlyWindowLike }).window;
  const doc = (globalThis as { document?: { pointerLockElement?: Element | null } }).document;
  const lockOnClick = params.inputOptions?.lockOnClick !== false;
  const dragThresholdPx =
    typeof params.inputOptions?.dragLook === 'object' &&
    typeof params.inputOptions.dragLook.thresholdPx === 'number'
      ? params.inputOptions.dragLook.thresholdPx
      : 4;

  const onKeyDown = (ev: Event): void => {
    const e = ev as KeyboardEvent;
    if (params.isStopped() || e.repeat || e.metaKey || e.isComposing || e.defaultPrevented) return;
    if (isEditableTarget(e.target)) return;
    if (typeof e.code === 'string' && e.code.length > 0) pendingKeys.set(e.code, e);
  };
  const onKeyUp = (ev: Event): void => {
    const e = ev as KeyboardEvent;
    if (typeof e.code === 'string') pendingKeys.delete(e.code);
  };
  const onBlur = (): void => {
    pendingKeys.clear();
    earlyPointerId = -1;
  };
  const onPointerDown = (ev: Event): void => {
    const e = ev as PointerEvent;
    if (params.isStopped() || !lockOnClick || doc?.pointerLockElement || earlyPointerId !== -1) {
      return;
    }
    if (!e.isPrimary || e.button !== 0 || e.pointerType === 'touch' || isEditableTarget(e.target)) {
      return;
    }
    earlyPointerId = e.pointerId;
    earlyStartX = e.clientX;
    earlyStartY = e.clientY;
    earlyMoved = false;
  };
  const onPointerMove = (ev: Event): void => {
    const e = ev as PointerEvent;
    if (e.pointerId !== earlyPointerId || earlyMoved) return;
    if (Math.hypot(e.clientX - earlyStartX, e.clientY - earlyStartY) >= dragThresholdPx) {
      earlyMoved = true;
    }
  };
  const onPointerUp = (ev: Event): void => {
    const e = ev as PointerEvent;
    if (e.pointerId !== earlyPointerId) return;
    const shouldLock =
      !earlyMoved && lockOnClick && !params.isStopped() && !doc?.pointerLockElement;
    earlyPointerId = -1;
    if (shouldLock && typeof params.canvas?.requestPointerLock === 'function') {
      try {
        void Promise.resolve(params.canvas.requestPointerLock()).catch(() => {});
      } catch {
        // Ignore restricted-frame pointer-lock errors.
      }
    }
  };
  const onPointerCancel = (ev: Event): void => {
    if ((ev as PointerEvent).pointerId === earlyPointerId) earlyPointerId = -1;
  };

  const detach = (): void => {
    if (typeof win?.removeEventListener === 'function') {
      win.removeEventListener('keydown', onKeyDown);
      win.removeEventListener('keyup', onKeyUp);
      win.removeEventListener('blur', onBlur);
      win.removeEventListener('pointermove', onPointerMove);
      win.removeEventListener('pointerup', onPointerUp);
      win.removeEventListener('pointercancel', onPointerCancel);
    }
    if (typeof params.canvas?.removeEventListener === 'function') {
      params.canvas.removeEventListener('pointerdown', onPointerDown);
    }
  };

  if (typeof win?.addEventListener === 'function') {
    win.addEventListener('keydown', onKeyDown);
    win.addEventListener('keyup', onKeyUp);
    win.addEventListener('blur', onBlur);
    win.addEventListener('pointermove', onPointerMove);
    win.addEventListener('pointerup', onPointerUp);
    win.addEventListener('pointercancel', onPointerCancel);
  }
  if (typeof params.canvas?.addEventListener === 'function') {
    params.canvas.addEventListener('pointerdown', onPointerDown);
  }

  const ready = import('./input-boot.ts')
    .then(({ defaultBindings, startInput }) => {
      detach();
      if (params.isStopped()) {
        pendingKeys.clear();
        return;
      }
      const inputOpts: InputOptions = {
        bindings: defaultBindings,
        touch: false,
        ...params.inputOptions,
      };
      if (params.onPublish) inputOpts.onPublish = params.onPublish;
      const input = startInput(params.canvas, params.buffer, inputOpts);
      activeInput = input;
      params.onInput(input);
      if (
        pendingKeys.size > 0 &&
        typeof KeyboardEvent === 'function' &&
        typeof win?.dispatchEvent === 'function'
      ) {
        for (const held of pendingKeys.values()) {
          win.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: held.key,
              code: held.code,
              location: held.location,
              ctrlKey: held.ctrlKey,
              shiftKey: held.shiftKey,
              altKey: held.altKey,
              metaKey: held.metaKey,
              cancelable: true,
            }),
          );
        }
      }
      pendingKeys.clear();
    })
    .catch((err) => {
      detach();
      pendingKeys.clear();
      params.onError(err);
    });

  return {
    ready,
    stop() {
      detach();
      pendingKeys.clear();
      earlyPointerId = -1;
      params.onInput(undefined);
      activeInput?.stop();
      activeInput = undefined;
    },
  };
}
