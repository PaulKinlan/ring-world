// Live core-shell wrapper connecting Exploration History (#5983, #6111) to App state,
// `onRingChange` refresh, lazy generator & photo loading, and safe SPA/full travel confirmation.
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { JOURNAL_GENERATOR_LABELS } from '../expedition-journal/model.ts';
import { attachExplorationHistory, type ExplorationHistoryController } from './boot.ts';
import {
  buildCanonicalHistoryLink,
  formatRingDisplayName,
  normalizeCanonicalPath,
  slugifyRingName,
} from './links.ts';
import { loadDayPostcardObjectUrl } from './sources-idb.ts';
import type { ExplorationRawSnapshot, HistoryTravelTarget } from './types.ts';

export const EXPLORATION_HISTORY_OPEN_EVENT = 'arcward:open-exploration-history';

export interface ExplorationHistoryShellOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly showTrigger?: boolean;
  readonly onTravel?: (canonicalPath: string, target: HistoryTravelTarget) => void;
}

export function attachExplorationHistoryShell(
  app: App,
  opts: ExplorationHistoryShellOptions = {},
): () => void {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  if (!doc || typeof doc.createElement !== 'function' || !doc.body) {
    return () => undefined;
  }

  const getKnownGenerators = (): ReadonlySet<string> => {
    const known = new Set(Object.keys(JOURNAL_GENERATOR_LABELS));
    const activeGen = app.spec?.generator?.trim().toLowerCase();
    if (activeGen) known.add(activeGen);
    return known;
  };

  let ctrl: ExplorationHistoryController | null = null;
  const getCurrentSession = (): ExplorationRawSnapshot['currentSession'] => {
    const spec = app.spec;
    if (!spec) return null;
    const rk = ringKey(spec);
    const ringSlug = slugifyRingName(spec.name || 'amber-hollow');
    const context = app.address?.shared ? 'shared' : 'private';
    const generatorId = spec.generator ?? 'ring-v1';
    const live = app.readCurrentView?.() ?? app.readLiveView?.() ?? null;
    const pos = live?.pos ?? null;
    const look = live?.look;
    return {
      ringKey: rk,
      ringSlug,
      ringName: formatRingDisplayName(spec.name || ringSlug),
      context,
      generatorId,
      canonicalUrl: buildCanonicalHistoryLink({
        ringSlug,
        context,
        generatorId,
        spec,
        pos,
        look,
      }),
      pos,
      vehicle: null,
    };
  };

  const subscribeRingChange =
    typeof app.onRingChange === 'function' ? app.onRingChange.bind(app) : null;

  ctrl = attachExplorationHistory({
    doc,
    win: win ?? null,
    showTrigger: opts.showTrigger,
    knownGenerators: getKnownGenerators,
    getCurrentSession,
    onRingChange: subscribeRingChange,
    photoLoader: (photo) => loadDayPostcardObjectUrl(photo.key),
    onConfirmTravel: (target) => {
      const safePath = normalizeCanonicalPath(target.canonicalUrl).path;
      if (!safePath) return;
      ctrl?.close();
      if (opts.onTravel) {
        opts.onTravel(safePath, target);
        return;
      }
      if (!win) return;
      void import('../skeleton/spa-ring-nav.ts')
        .then(({ navigateRingUrl }) => {
          navigateRingUrl(safePath, { app, win });
        })
        .catch(() => {
          try {
            win.location?.assign?.(safePath);
          } catch {
            // Ignore navigation errors in synthetic hosts.
          }
        });
    },
  });

  const onOpenEvent = (ev: Event): void => {
    ev.preventDefault?.();
    void ctrl?.open();
  };
  doc.addEventListener?.(EXPLORATION_HISTORY_OPEN_EVENT, onOpenEvent);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    doc.removeEventListener?.(EXPLORATION_HISTORY_OPEN_EVENT, onOpenEvent);
    ctrl?.dispose();
    ctrl = null;
  };
}
