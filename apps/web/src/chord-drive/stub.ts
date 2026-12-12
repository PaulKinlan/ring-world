// Lightweight Personal Ship listener for `?flags=chord-drive` (#331, #4765).
// Loaded lazily inside flag `apply()` so bare `/` walking sessions skip `@arcward/{sim,worldgen,ui}`.
import type { App } from '../app.ts';
import { subscribeCraftTelemetry } from '../craft/bridge.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import type { ChordDriveController } from './boot.ts';

const CHORD_DRIVE_ACTION_EVENT = 'arcward:chord-drive-action';

/** Watches craft telemetry and defers loading `chord-drive/boot.ts` until `tier === 'ship'` or action. */
export function attachChordDriveStub(app: App): () => void {
  let stopped = false;
  let loading = false;
  let controller: ChordDriveController | undefined;
  const pendingActions: unknown[] = [];
  const doc = typeof document !== 'undefined' ? document : undefined;

  const cleanupStub = (): void => {
    offTelemetry();
    doc?.removeEventListener?.(CHORD_DRIVE_ACTION_EVENT, onAction);
  };

  const activate = (): void => {
    if (stopped || loading || controller) return;
    loading = true;
    void import('./boot.ts').then(
      ({ attachChordDrive }) => {
        loading = false;
        cleanupStub();
        if (stopped) return;
        controller = attachChordDrive(app);
        if (doc && typeof CustomEvent === 'function' && pendingActions.length > 0) {
          for (const detail of pendingActions.splice(0)) {
            try {
              doc.dispatchEvent(new CustomEvent(CHORD_DRIVE_ACTION_EVENT, { detail }));
            } catch {
              // Ignore action replay errors.
            }
          }
        }
      },
      (err: unknown) => {
        loading = false;
        reportLazyImportError(err, 'chord-drive-flag');
      },
    );
  };

  const onAction = (ev: Event): void => {
    if (stopped || controller) return;
    const detail = (ev as CustomEvent<unknown>)?.detail;
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      pendingActions.push(detail);
    }
    activate();
  };

  const offTelemetry = subscribeCraftTelemetry(app, (craft) => {
    if (craft?.tier === 'ship') {
      activate();
    }
  });
  doc?.addEventListener?.(CHORD_DRIVE_ACTION_EVENT, onAction);

  return () => {
    stopped = true;
    pendingActions.length = 0;
    cleanupStub();
    controller?.stop();
    controller = undefined;
  };
}
