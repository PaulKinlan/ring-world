// Runtime bridge for `?flags=world-lab` (#2219): publishes current geometry & generator state
// to the dormant `@arcward/ui` `world-lab` panel and navigates cleanly when the player launches
// a new geometry/generator configuration.
import { obs } from '@arcward/obs';
import {
  parseWorldLabSelectionFromHref,
  WORLD_LAB_APPLY_EVENT,
  WORLD_LAB_DEFAULT_GENERATORS,
  WORLD_LAB_EVENT,
  WORLD_LAB_READY_EVENT,
  type WorldLabApplyDetail,
  type WorldLabDetail,
  type WorldLabGeneratorOption,
} from '@arcward/ui';
import { listWorldGeneratorMeta } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { installSpaPopstateSync, navigateRingUrl } from '../skeleton/spa-ring-nav.ts';

export const MAX_WORLD_LAB_URL_CHARS = 2048;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readOwn<T = unknown>(obj: Record<string, unknown>, key: string): T | undefined {
  return Object.hasOwn(obj, key) ? (obj[key] as T) : undefined;
}

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Validates that a World Lab launch URL is a bounded, control-free, single-slash relative path. */
export function isSafeWorldLabLaunchUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  if (raw.length === 0 || raw.length > MAX_WORLD_LAB_URL_CHARS) return false;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return false;
  if (hasControlChars(raw)) return false;
  return true;
}

export interface AttachWorldLabOptions {
  readonly navigate?: (path: string) => void;
  readonly generators?: readonly WorldLabGeneratorOption[];
  /** When `true`, opens the World Lab dialog immediately on initial publication (#4765). */
  readonly openOnStart?: boolean;
}

/**
 * Merges `@arcward/worldgen`'s live registered generators with `@arcward/ui`'s curated
 * World Lab catalog metadata so newly registered generators automatically appear in World Lab.
 */
export function resolveLiveWorldLabGenerators(): readonly WorldLabGeneratorOption[] {
  const curatedById = new Map<string, WorldLabGeneratorOption>(
    WORLD_LAB_DEFAULT_GENERATORS.map((g) => [g.id, g]),
  );
  let live: ReturnType<typeof listWorldGeneratorMeta>;
  try {
    const rawLive = listWorldGeneratorMeta();
    live = Array.isArray(rawLive) ? rawLive : [];
  } catch {
    live = [];
  }
  const liveById = new Map(live.map((g) => [g.id, g]));
  const ordered: WorldLabGeneratorOption[] = [];
  const seen = new Set<string>();

  for (const curated of WORLD_LAB_DEFAULT_GENERATORS) {
    if (liveById.size === 0 || liveById.has(curated.id)) {
      ordered.push(curated);
      seen.add(curated.id);
    }
  }
  for (const gen of live) {
    if (!gen || typeof gen.id !== 'string' || seen.has(gen.id)) continue;
    const curated = curatedById.get(gen.id);
    if (curated) {
      ordered.push(curated);
    } else {
      const ends = Array.isArray(gen.supportsEnds) ? gen.supportsEnds : [];
      const capsOnly = ends.length === 1 && ends[0] === 'caps';
      ordered.push({
        id: gen.id,
        label: `${gen.label} (${gen.id})`,
        description: gen.summary,
        category: capsOnly ? "O'Neill Habitat" : 'Biomes',
        recommendedEnds: capsOnly ? 'caps' : 'rim',
        recommendedBands: 1,
      });
    }
    seen.add(gen.id);
  }
  return ordered.length > 0 ? ordered : WORLD_LAB_DEFAULT_GENERATORS;
}

/** Attaches the `?flags=world-lab` bridge once `app.started` resolves. */
export function attachWorldLab(app: App, opts: AttachWorldLabOptions = {}): () => void {
  const safeOpts: AttachWorldLabOptions = isPlainRecord(opts) ? opts : {};
  const generators =
    Array.isArray(safeOpts.generators) && safeOpts.generators.length > 0
      ? safeOpts.generators
      : resolveLiveWorldLabGenerators();
  let disposed = false;
  let offRing: (() => void) | undefined;
  let seenReady = false;
  let pendingOpen = safeOpts.openOnStart === true;

  const currentHref = (): string => {
    try {
      if (typeof window !== 'undefined' && typeof window.location?.href === 'string') {
        const href = window.location.href;
        if (href && !hasControlChars(href) && href.length <= MAX_WORLD_LAB_URL_CHARS * 2) {
          return href;
        }
      }
    } catch {
      // Ignore synthetic location getter errors.
    }
    return '/r/amber-hollow?flags=world-lab';
  };

  const publish = (open?: boolean) => {
    if (disposed || typeof document === 'undefined') return;
    const href = currentHref();
    const spec = app.spec && isPlainRecord(app.spec) ? app.spec : undefined;
    const finiteOrZero = (v: unknown): number =>
      typeof v === 'number' && Number.isFinite(v) ? (v === 0 ? 0 : v) : 0;
    const specPhysics = spec
      ? {
          ...(spec.ends === 'caps' || spec.ends === 'rim' ? { ends: spec.ends } : {}),
          radiusM: finiteOrZero(spec.radiusM),
          widthM: finiteOrZero(spec.widthM),
          gravityG: finiteOrZero(spec.gravityG),
          spinMps: finiteOrZero(spec.spinMps),
          rotationS: finiteOrZero(spec.rotationS),
        }
      : undefined;
    let selection: ReturnType<typeof parseWorldLabSelectionFromHref>;
    try {
      selection = parseWorldLabSelectionFromHref(href);
    } catch {
      selection = { preset: 'open-ring', ends: 'rim', bands: 1, generator: 'ring-v1' };
    }
    const detail: WorldLabDetail = {
      active: true,
      ...(open !== undefined ? { open } : {}),
      currentHref: href,
      selection,
      generators,
      ...(specPhysics ? { specPhysics } : {}),
    };
    try {
      document.dispatchEvent(new CustomEvent<WorldLabDetail>(WORLD_LAB_EVENT, { detail }));
    } catch {
      // Isolate synthetic dispatch failures cleanly.
    }
  };

  const onReady = () => {
    if (disposed) return;
    seenReady = true;
    const open = pendingOpen ? true : undefined;
    pendingOpen = false;
    publish(open);
  };

  const onApply = (ev: Event) => {
    if (disposed) return;
    const rawDetail = (ev as CustomEvent<WorldLabApplyDetail | undefined>).detail;
    if (!isPlainRecord(rawDetail)) return;
    const url = readOwn<unknown>(rawDetail, 'url');
    if (!isSafeWorldLabLaunchUrl(url)) return;
    const rawSel = readOwn<unknown>(rawDetail, 'selection');
    const sel = isPlainRecord(rawSel) ? rawSel : undefined;
    const presetVal = sel ? readOwn<unknown>(sel, 'preset') : undefined;
    const endsVal = sel ? readOwn<unknown>(sel, 'ends') : undefined;
    const bandsVal = sel ? readOwn<unknown>(sel, 'bands') : undefined;
    const genVal = sel ? readOwn<unknown>(sel, 'generator') : undefined;
    const livingVal = sel ? readOwn<unknown>(sel, 'livingExplore') : undefined;
    try {
      obs.event('world_lab.launch', {
        preset: typeof presetVal === 'string' && presetVal.length <= 64 ? presetVal : 'open-ring',
        ends: endsVal === 'caps' || endsVal === 'rim' ? endsVal : 'rim',
        bands:
          typeof bandsVal === 'number' && Number.isFinite(bandsVal) && bandsVal >= 1
            ? Math.min(24, Math.floor(bandsVal))
            : 1,
        generator:
          typeof genVal === 'string' &&
          genVal.length > 0 &&
          genVal.length <= 64 &&
          !hasControlChars(genVal)
            ? genVal
            : 'ring-v1',
        livingExplore: livingVal !== false,
      });
    } catch {
      // Isolate telemetry errors cleanly.
    }
    if (typeof safeOpts.navigate === 'function') {
      try {
        safeOpts.navigate(url);
      } catch {
        // Isolate caller-supplied navigate hook throws.
      }
    } else navigateRingUrl(url, { app, win: typeof window !== 'undefined' ? window : null });
  };

  let offPopstate: (() => void) | undefined;
  const onOpenWorldLab = (ev: Event) => {
    if (disposed) return;
    ev.preventDefault();
    if (!seenReady) pendingOpen = true;
    publish(true);
  };

  void app.started.then(
    (ok) => {
      if (!ok || disposed || typeof document === 'undefined') return;
      offPopstate = installSpaPopstateSync(app, typeof window !== 'undefined' ? window : null);
      try {
        document.addEventListener(WORLD_LAB_READY_EVENT, onReady);
        document.addEventListener(WORLD_LAB_APPLY_EVENT, onApply);
        document.addEventListener('arcward:open-world-lab', onOpenWorldLab);
      } catch {
        // Ignore synthetic listener registration errors.
      }
      try {
        offRing = app.onRingChange?.(() => {
          if (!disposed) publish();
        });
      } catch {
        offRing = undefined;
      }
      publish(safeOpts.openOnStart === true ? true : undefined);
    },
    () => {
      // Optional World Lab flag; startup errors are handled by the shell.
    },
  );

  return () => {
    if (disposed) return;
    disposed = true;
    offPopstate?.();
    offPopstate = undefined;
    const stopRing = offRing;
    offRing = undefined;
    try {
      stopRing?.();
    } catch {
      // Continue cleanup even if onRingChange disposer throws.
    }
    if (typeof document !== 'undefined') {
      try {
        document.removeEventListener(WORLD_LAB_READY_EVENT, onReady);
        document.removeEventListener(WORLD_LAB_APPLY_EVENT, onApply);
        document.removeEventListener('arcward:open-world-lab', onOpenWorldLab);
        document.dispatchEvent(
          new CustomEvent<WorldLabDetail>(WORLD_LAB_EVENT, {
            detail: {
              active: false,
              currentHref: '/r/amber-hollow',
              selection: { preset: 'open-ring', ends: 'rim', bands: 1, generator: 'ring-v1' },
            },
          }),
        );
      } catch {
        // Ignore teardown errors.
      }
    }
  };
}
