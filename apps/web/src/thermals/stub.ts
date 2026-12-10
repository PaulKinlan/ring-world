// Lightweight KeyL & aloft listener for `?flags=ring-thermals` (#173, #4765).
// Loaded lazily inside flag `apply()` so bare `/` on-foot cold boot skips `@arcward/{sim,worldgen,ui}`.
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { RingThermalsController } from './boot.ts';

const ALOFT_CLIMB_M = 3;
const SKY_SPAWN_H_M = 25;

function shouldHandleThermalsStubHotkey(ev: KeyboardEvent, doc: Document): boolean {
  if (!ev || !doc) return false;
  if (
    ev.defaultPrevented ||
    ev.repeat ||
    ev.isComposing ||
    ev.keyCode === 229 ||
    ev.altKey ||
    ev.shiftKey ||
    ev.ctrlKey ||
    ev.metaKey
  ) {
    return false;
  }
  if (ev.code !== 'KeyL') return false;
  if (isEditableKeyTarget(ev, doc)) return false;
  if (hasOpenModalDialog(doc)) return false;
  if (isCleanViewActive(doc)) return false;
  return true;
}

/** Defers loading `thermals/boot.ts` until `KeyL`, flight mode, sky spawn, or climbing aloft. */
export function attachRingThermalsStub(app: App): () => void {
  let stopped = false;
  let loading = false;
  let controller: RingThermalsController | undefined;
  let spawnH: number | null = null;
  const doc = typeof document !== 'undefined' ? document : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;

  const cleanupStub = (): void => {
    win?.removeEventListener?.('keydown', onStubKeyDown);
    offView?.();
    offRing?.();
  };

  const activate = (): void => {
    if (stopped || loading || controller) return;
    loading = true;
    void import('./boot.ts').then(
      ({ attachRingThermals }) => {
        loading = false;
        cleanupStub();
        if (stopped) return;
        controller = attachRingThermals(app, { progressiveInit: true });
      },
      () => {
        loading = false;
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );
  };

  const onStubKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || controller || !doc) return;
    if (!shouldHandleThermalsStubHotkey(ev, doc)) return;
    ev.preventDefault();
    activate();
  };

  const offRing = app.onRingChange?.(() => {
    spawnH = null;
  });

  const offView = app.sim?.on?.('view', (m) => {
    if (stopped || controller) return;
    if (m?.mode === 'fly') {
      activate();
      return;
    }
    const h = m?.pos?.h;
    if (typeof h === 'number' && Number.isFinite(h)) {
      if (spawnH === null) {
        spawnH = h;
        // `m.pos.h` is ring-datum elevation (terrain height + eye height), not AGL.
        // Only treat initial walk spawn as a sky spawn when the address explicitly set `alt=`.
        const explicitAlt = app.address?.alt;
        if (
          typeof explicitAlt === 'number' &&
          Number.isFinite(explicitAlt) &&
          explicitAlt >= SKY_SPAWN_H_M
        ) {
          activate();
        }
        return;
      }
      if (h - spawnH >= ALOFT_CLIMB_M) activate();
    }
  });

  win?.addEventListener?.('keydown', onStubKeyDown);

  return () => {
    stopped = true;
    cleanupStub();
    controller?.stop();
    controller = undefined;
  };
}
