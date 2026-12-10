// Lazy-loaded main-thread controller for `?flags=migration-flocks` (Refs #2219).
// Syncs active ring key, `prefers-reduced-motion: reduce`, and live seasonal ecology snapshots
// (`arcward:ecology` on `window` / `document`: `seasonQuarter`, `seasonPhaseDeg`,
// `migrationHeadingRad`, `migrationIntensity`) into `MigrationFlocksPass` cleanly.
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
  readonly win?: Partial<Pick<Window, 'matchMedia' | 'addEventListener' | 'removeEventListener'>>;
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

interface ParsedEcologySnapshot {
  readonly seasonQuarter?: number;
  readonly headingRad?: number;
  readonly intensity?: number;
}

function parseQuarterToken(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const q = Math.floor(raw) % 4;
    return q < 0 ? q + 4 : q;
  }
  if (typeof raw !== 'string') return undefined;
  switch (raw.trim().toLowerCase()) {
    case 'spring':
    case 'spring-bloom':
      return 0;
    case 'summer':
    case 'summer-peak':
      return 1;
    case 'autumn':
    case 'fall':
    case 'autumn-drift':
      return 2;
    case 'winter':
    case 'winter-refuge':
      return 3;
    default:
      return undefined;
  }
}

function parseEcologySnapshot(detail: unknown): ParsedEcologySnapshot | undefined {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return undefined;
  const rec = detail as {
    seasonQuarter?: unknown;
    seasonPhaseDeg?: unknown;
    season?: unknown;
    seasonKind?: unknown;
    migrationHeadingRad?: unknown;
    migrationIntensity?: unknown;
  };
  let seasonQuarter =
    parseQuarterToken(rec.seasonQuarter) ??
    parseQuarterToken(rec.season) ??
    parseQuarterToken(rec.seasonKind);
  if (
    seasonQuarter === undefined &&
    typeof rec.seasonPhaseDeg === 'number' &&
    Number.isFinite(rec.seasonPhaseDeg)
  ) {
    const wrapped = ((rec.seasonPhaseDeg % 360) + 360) % 360;
    seasonQuarter = Math.floor(wrapped / 90) % 4;
  }
  const headingRad =
    typeof rec.migrationHeadingRad === 'number' && Number.isFinite(rec.migrationHeadingRad)
      ? rec.migrationHeadingRad
      : undefined;
  const intensity =
    typeof rec.migrationIntensity === 'number' && Number.isFinite(rec.migrationIntensity)
      ? Math.max(0, Math.min(1, rec.migrationIntensity))
      : undefined;
  if (seasonQuarter === undefined && headingRad === undefined && intensity === undefined) {
    return undefined;
  }
  return {
    ...(seasonQuarter !== undefined ? { seasonQuarter } : {}),
    ...(headingRad !== undefined ? { headingRad } : {}),
    ...(intensity !== undefined ? { intensity } : {}),
  };
}

export function attachMigrationFlocks(
  app: App,
  opts: AttachMigrationFlocksOptions = {},
): MigrationFlocksController {
  const win =
    opts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Partial<
          Pick<Window, 'matchMedia' | 'addEventListener' | 'removeEventListener'>
        >)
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
  let ecologyHeadingRad: number | undefined;
  let ecologyIntensity: number | undefined;
  const seenEvents = new WeakSet<Event>();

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
    const effectiveHeading = flocksConfig.headingRad ?? ecologyHeadingRad;
    const effectiveIntensity = flocksConfig.intensity ?? ecologyIntensity;
    sender.send(activeKey, {
      ...flocksConfig,
      ...(effectiveHeading !== undefined ? { headingRad: effectiveHeading } : {}),
      ...(effectiveIntensity !== undefined ? { intensity: effectiveIntensity } : {}),
      ...(effectiveQuarter !== undefined ? { seasonQuarter: effectiveQuarter } : {}),
      reducedMotion,
    });
  };

  const onEcologyEvent = (ev: Event): void => {
    if (stopped) return;
    if (ev && typeof ev === 'object') {
      if (seenEvents.has(ev)) return;
      seenEvents.add(ev);
    }
    const parsed = parseEcologySnapshot((ev as CustomEvent)?.detail);
    if (!parsed) return;
    let changed = false;
    if (parsed.seasonQuarter !== undefined && parsed.seasonQuarter !== ecologyQuarter) {
      ecologyQuarter = parsed.seasonQuarter;
      changed = true;
    }
    if (parsed.headingRad !== undefined && parsed.headingRad !== ecologyHeadingRad) {
      ecologyHeadingRad = parsed.headingRad;
      changed = true;
    }
    if (parsed.intensity !== undefined && parsed.intensity !== ecologyIntensity) {
      ecologyIntensity = parsed.intensity;
      changed = true;
    }
    if (changed) {
      pushState();
    }
  };

  const onFlocksStateEvent = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<Partial<MigrationFlocksConfigInput>>)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    flocksConfig = sanitizeMigrationFlocksConfig({ ...flocksConfig, ...detail });
    if (typeof detail.reducedMotion === 'boolean') {
      reducedMotion = detail.reducedMotion;
    }
    pushState();
  };

  // Live Ecology HUD dispatches `arcward:ecology` on `window`; listen on both `window` & `document`
  // with `WeakSet<Event>` deduplication so synthetic document dispatchers also work cleanly.
  win?.addEventListener?.(ECOLOGY_EVENT_NAME, onEcologyEvent, { passive: true });
  doc?.addEventListener(ECOLOGY_EVENT_NAME, onEcologyEvent, { passive: true });
  doc?.addEventListener(MIGRATION_FLOCKS_STATE_EVENT, onFlocksStateEvent, { passive: true });

  const unsubRing = app?.onRingChange?.((next) => {
    if (stopped) return;
    activeKey = safeRingKey(next.spec);
    ecologyQuarter = undefined;
    ecologyHeadingRad = undefined;
    ecologyIntensity = undefined;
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
      win?.removeEventListener?.(ECOLOGY_EVENT_NAME, onEcologyEvent);
      doc?.removeEventListener(ECOLOGY_EVENT_NAME, onEcologyEvent);
      doc?.removeEventListener(MIGRATION_FLOCKS_STATE_EVENT, onFlocksStateEvent);
      sender?.clear(activeKey || undefined);
      sender?.close();
    },
  };
}
