// Lightweight resting `/r/` gate for `?flags=shared-world-sync` (#4765).
// Loaded lazily inside flag `apply()` so bare `/` (/r/ untouched worlds) skips `boot.ts`,
// `client.ts`, and the 141 kB `net` worker host until entering a `/w/<ring>` shared world.
import type { App } from '../app.ts';
import type { SharedWorldSyncController } from './boot.ts';
import { isSharedWorldPath, resolveWindowPathname } from './pathname.ts';

const SYNC_EVENT = 'arcward:shared-world-sync';

function emitOfflineStatus(app: App): void {
  if (typeof document === 'undefined' || typeof CustomEvent !== 'function') return;
  const spec = app?.spec;
  const rawGen = typeof spec?.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  const generator = rawGen || 'ring-v1';
  const ends = spec?.ends === 'caps' ? 'caps' : 'rim';
  let optionBPairCount = 0;
  if (ends === 'caps') {
    const rawBands = spec?.bands;
    if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
      if (rawBands >= 2) {
        const n = Math.floor(rawBands);
        optionBPairCount = n % 2 === 0 ? Math.min(12, n / 2) : Math.min(12, n);
      }
    } else if (generator === 'oneill-banded-v1') {
      optionBPairCount = 3;
    }
  }
  const stripSurface =
    ends !== 'caps' ? 'open-ring' : optionBPairCount > 0 ? 'land-strip' : 'option-a-cylinder';
  try {
    document.dispatchEvent(
      new CustomEvent(SYNC_EVENT, {
        detail: {
          active: true,
          sharedMode: false,
          ringKey: spec?.name ?? '',
          generator,
          habitatEnds: ends,
          optionBPairCount,
          stripSurface,
          region: null,
          activeRegions: [],
          hideAgents: false,
          pendingCount: 0,
          appliedCount: 0,
          handoffCount: 0,
          retryCount: 0,
          rejectedCount: 0,
          evictedCount: 0,
          online: false,
          lastError: null,
        },
      }),
    );
  } catch {
    // Ignore synthetic DOM dispatch errors.
  }
}

export function attachSharedWorldSyncStub(app: App): () => void {
  let stopped = false;
  let upgrading = false;
  let ctrl: SharedWorldSyncController | undefined;
  let offRing: (() => void) | undefined;

  const detachRing = () => {
    try {
      offRing?.();
    } catch {
      // Ignore ring teardown throws.
    }
    offRing = undefined;
  };

  const upgrade = () => {
    if (stopped || ctrl || upgrading) return;
    upgrading = true;
    detachRing();
    void import('./boot.ts')
      .then(({ attachSharedWorldSync }) => {
        if (stopped) return;
        ctrl = attachSharedWorldSync(app);
      })
      .catch(() => {
        upgrading = false;
      });
  };

  if (isSharedWorldPath(resolveWindowPathname())) {
    upgrade();
  } else {
    emitOfflineStatus(app);
    if (typeof app.onRingChange === 'function') {
      try {
        offRing = app.onRingChange(() => {
          if (stopped) return;
          if (isSharedWorldPath(resolveWindowPathname())) {
            upgrade();
          } else {
            emitOfflineStatus(app);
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
    detachRing();
    ctrl?.stop();
    ctrl = undefined;
  };
}
