// Lazy-loaded main-thread controller for `?flags=migration-flocks` (Refs #2219).
// Syncs active ring key, `prefers-reduced-motion: reduce`, and live seasonal ecology phase
// (`arcward:ecology` `seasonKind`) into `MigrationFlocksPass` cleanly.
import type { RingKey, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import {
  createMigrationFlocksSender,
  type MigrationFlocksConfigInput,
  type MigrationFlocksSender,
  sanitizeMigrationFlocksConfig,
} from './render-bridge.ts';

export const MIGRATION_FLOCKS_STATE_EVENT = 'arcward:migration-flocks-state';
const ECOLOGY_EVENT_NAME = 'arcward:ecology';

export interface MigrationFlocksController {
  refreshNow(): void;
  setFlocksState(patch: Partial<MigrationFlocksConfigInput>): void;
  stop(): void;
}

export interface AttachMigrationFlocksOptions {
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: MigrationFlocksSender | null;
  readonly win?: Pick<Window, 'matchMedia'>;
  readonly doc?: Pick<Document, 'addEventListener' | 'removeEventListener'>;
}

function safeRingKey(spec: RingSpec | null | undefined): RingKey {
  if (!spec || typeof spec !== 'object') return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function parseSeasonQuarter(detail: unknown): number | undefined {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return undefined;
  const rec = detail as { seasonKind?: unknown; season?: unknown; seasonQuarter?: unknown };
  if (typeof rec.seasonQuarter === 'number' && Number.isFinite(rec.seasonQuarter)) {
    const q = Math.floor(rec.seasonQuarter) % 4;
    return q < 0 ? q + 4 : q;
  }
  const raw = typeof rec.seasonKind === 'string' ? rec.seasonKind : rec.season;
  if (typeof raw !== 'string') return undefined;
  switch (raw.trim().toLowerCase()) {
    case 'spring':
      return 0;
    case 'summer':
      return 1;
    case 'autumn':
    case 'fall':
      return 2;
    case 'winter':
      return 3;
    default:
      return undefined;
  }
}

export function attachMigrationFlocks(
  app: App,
  opts: AttachMigrationFlocksOptions = {},
): MigrationFlocksController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Pick<Window, 'matchMedia'>)
      : undefined);
  const doc =
    opts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: MigrationFlocksSender | null =
    opts.renderSender ?? (opts.renderPort ? createMigrationFlocksSender(opts.renderPort) : null);

  let stopped = false;
  let activeKey = safeRingKey(app?.spec);
  let reducedMotion = false;
  let flocksConfig: MigrationFlocksConfigInput = { active: true };
  let ecologyQuarter: number | undefined;

  let mql: MediaQueryList | null = null;
  const onMqlChange = (ev: MediaQueryListEvent): void => {
    if (stopped) return;
    reducedMotion = Boolean(ev.matches);
    sender?.setReducedMotion(reducedMotion);
  };

  if (typeof win?.matchMedia === 'function') {
    try {
      mql = win.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = Boolean(mql.matches);
      mql.addEventListener?.('change', onMqlChange);
    } catch {
      mql = null;
    }
  }

  const pushState = (): void => {
    if (stopped || !sender) return;
    if (!activeKey && app?.spec) {
      activeKey = safeRingKey(app.spec);
    }
    if (!activeKey) return;
    const effectiveQuarter = flocksConfig.seasonQuarter ?? ecologyQuarter;
    sender.send(activeKey, {
      ...flocksConfig,
      ...(effectiveQuarter !== undefined ? { seasonQuarter: effectiveQuarter } : {}),
      reducedMotion,
    });
  };

  const onEcologyEvent = (ev: Event): void => {
    if (stopped) return;
    const nextQuarter = parseSeasonQuarter((ev as CustomEvent)?.detail);
    if (nextQuarter !== undefined && nextQuarter !== ecologyQuarter) {
      ecologyQuarter = nextQuarter;
      pushState();
    }
  };

  const onFlocksStateEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<MigrationFlocksConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    flocksConfig = sanitizeMigrationFlocksConfig({ ...flocksConfig, ...detail });
    pushState();
  };

  doc?.addEventListener(ECOLOGY_EVENT_NAME, onEcologyEvent, { passive: true });
  doc?.addEventListener(MIGRATION_FLOCKS_STATE_EVENT, onFlocksStateEvent, { passive: true });

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    activeKey = safeRingKey(next.spec);
    ecologyQuarter = undefined;
    pushState();
  });

  if (!activeKey && app?.started) {
    void app.started.then((ok) => {
      if (stopped || !ok || !app.spec) return;
      activeKey = safeRingKey(app.spec);
      pushState();
    });
  }

  pushState();

  return {
    refreshNow: pushState,
    setFlocksState(patch) {
      if (stopped || !patch || typeof patch !== 'object') return;
      flocksConfig = sanitizeMigrationFlocksConfig({ ...flocksConfig, ...patch });
      if (typeof patch.reducedMotion === 'boolean') {
        reducedMotion = patch.reducedMotion;
      }
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      unsubRing?.();
      mql?.removeEventListener?.('change', onMqlChange);
      doc?.removeEventListener(ECOLOGY_EVENT_NAME, onEcologyEvent);
      doc?.removeEventListener(MIGRATION_FLOCKS_STATE_EVENT, onFlocksStateEvent);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
