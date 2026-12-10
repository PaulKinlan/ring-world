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
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function own<T extends object>(obj: T, key: string): unknown {
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function pickOwnPatch(raw: object): Partial<MigrationFlocksConfigInput> {
  const next: Record<string, unknown> = {};
  if (Object.hasOwn(raw, 'active')) next.active = own(raw, 'active');
  if (Object.hasOwn(raw, 'headingRad')) next.headingRad = own(raw, 'headingRad');
  if (Object.hasOwn(raw, 'intensity')) next.intensity = own(raw, 'intensity');
  if (Object.hasOwn(raw, 'seasonQuarter')) next.seasonQuarter = own(raw, 'seasonQuarter');
  if (Object.hasOwn(raw, 'reducedMotion')) next.reducedMotion = own(raw, 'reducedMotion');
  return next as Partial<MigrationFlocksConfigInput>;
}

interface ParsedEcologySnapshot {
  readonly seasonQuarter?: number;
  readonly headingRad?: number;
  readonly intensity?: number;
}

function parseQuarterToken(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const q = Math.floor(raw) % 4;
    const normalized = q < 0 ? q + 4 : q;
    return normalized === 0 ? 0 : normalized;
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
  let seasonQuarter =
    parseQuarterToken(own(detail, 'seasonQuarter')) ??
    parseQuarterToken(own(detail, 'season')) ??
    parseQuarterToken(own(detail, 'seasonKind'));
  const phaseDeg = own(detail, 'seasonPhaseDeg');
  if (seasonQuarter === undefined && typeof phaseDeg === 'number' && Number.isFinite(phaseDeg)) {
    const wrapped = ((phaseDeg % 360) + 360) % 360;
    const q = Math.floor(wrapped / 90) % 4;
    seasonQuarter = q === 0 ? 0 : q;
  }
  const headingRaw = own(detail, 'migrationHeadingRad');
  const headingRad =
    typeof headingRaw === 'number' && Number.isFinite(headingRaw)
      ? headingRaw === 0
        ? 0
        : headingRaw
      : undefined;
  const intensityRaw = own(detail, 'migrationIntensity');
  const intensity =
    typeof intensityRaw === 'number' && Number.isFinite(intensityRaw)
      ? Math.max(0, Math.min(1, intensityRaw))
      : undefined;
  if (seasonQuarter === undefined && headingRad === undefined && intensity === undefined) {
    return undefined;
  }
  return {
    ...(seasonQuarter !== undefined ? { seasonQuarter } : {}),
    ...(headingRad !== undefined ? { headingRad } : {}),
    ...(intensity !== undefined ? { intensity: intensity === 0 ? 0 : intensity } : {}),
  };
}

export function attachMigrationFlocks(
  app: App,
  opts: AttachMigrationFlocksOptions | null | undefined = {},
): MigrationFlocksController {
  const safeOpts: AttachMigrationFlocksOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win =
    safeOpts.win ??
    (typeof globalThis.window !== 'undefined'
      ? (globalThis.window as Partial<
          Pick<Window, 'matchMedia' | 'addEventListener' | 'removeEventListener'>
        >)
      : undefined);
  const doc =
    safeOpts.doc ??
    (typeof globalThis.document !== 'undefined'
      ? (globalThis.document as Pick<Document, 'addEventListener' | 'removeEventListener'>)
      : undefined);
  const sender: MigrationFlocksSender | null =
    safeOpts.renderSender ??
    (safeOpts.renderPort ? createMigrationFlocksSender(safeOpts.renderPort) : null);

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
    reducedMotion = Boolean(ev?.matches);
    try {
      sender?.setReducedMotion(reducedMotion);
    } catch {
      // Isolate render-sender failures.
    }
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
    try {
      sender.send(activeKey, {
        ...flocksConfig,
        ...(effectiveHeading !== undefined ? { headingRad: effectiveHeading } : {}),
        ...(effectiveIntensity !== undefined ? { intensity: effectiveIntensity } : {}),
        ...(effectiveQuarter !== undefined ? { seasonQuarter: effectiveQuarter } : {}),
        reducedMotion,
      });
    } catch {
      // Isolate render-sender failures.
    }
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
    const cleanPatch = pickOwnPatch(detail);
    flocksConfig = sanitizeMigrationFlocksConfig({ ...flocksConfig, ...cleanPatch });
    if (typeof cleanPatch.reducedMotion === 'boolean') {
      reducedMotion = cleanPatch.reducedMotion;
    }
    pushState();
  };

  // Live Ecology HUD dispatches `arcward:ecology` on `window`; listen on both `window` & `document`
  // with `WeakSet<Event>` deduplication so synthetic document dispatchers also work cleanly.
  try {
    win?.addEventListener?.(ECOLOGY_EVENT_NAME, onEcologyEvent, { passive: true });
  } catch {
    // Ignore detached or stubbed window targets.
  }
  try {
    doc?.addEventListener?.(ECOLOGY_EVENT_NAME, onEcologyEvent, { passive: true });
    doc?.addEventListener?.(MIGRATION_FLOCKS_STATE_EVENT, onFlocksStateEvent, { passive: true });
  } catch {
    // Ignore detached or stubbed document targets.
  }

  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app?.onRingChange?.((next) => {
      if (stopped) return;
      activeKey = safeRingKey(next?.spec);
      ecologyQuarter = undefined;
      ecologyHeadingRad = undefined;
      ecologyIntensity = undefined;
      pushState();
    });
  } catch {
    unsubRing = undefined;
  }

  if (!activeKey && app?.started) {
    void Promise.resolve(app.started)
      .then((ok) => {
        if (stopped || !ok || !app?.spec) return;
        activeKey = safeRingKey(app.spec);
        pushState();
      })
      .catch(() => {});
  }

  pushState();

  return {
    refreshNow: pushState,
    setFlocksState(patch) {
      if (stopped || !patch || typeof patch !== 'object' || Array.isArray(patch)) return;
      const cleanPatch = pickOwnPatch(patch);
      flocksConfig = sanitizeMigrationFlocksConfig({ ...flocksConfig, ...cleanPatch });
      if (typeof cleanPatch.reducedMotion === 'boolean') {
        reducedMotion = cleanPatch.reducedMotion;
      }
      pushState();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        unsubRing?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        mql?.removeEventListener?.('change', onMqlChange);
      } catch {
        // Ignore teardown errors.
      }
      try {
        win?.removeEventListener?.(ECOLOGY_EVENT_NAME, onEcologyEvent);
      } catch {
        // Ignore teardown errors.
      }
      try {
        doc?.removeEventListener?.(ECOLOGY_EVENT_NAME, onEcologyEvent);
        doc?.removeEventListener?.(MIGRATION_FLOCKS_STATE_EVENT, onFlocksStateEvent);
      } catch {
        // Ignore teardown errors.
      }
      try {
        sender?.clear(activeKey || undefined);
      } catch {
        // Ignore teardown errors.
      }
      try {
        sender?.close();
      } catch {
        // Ignore teardown errors.
      }
    },
  };
}
