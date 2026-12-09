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
import { listWorldGenerators } from '@arcward/worldgen';
import type { App } from '../app.ts';

export interface AttachWorldLabOptions {
  readonly navigate?: (path: string) => void;
  readonly generators?: readonly WorldLabGeneratorOption[];
}

/**
 * Merges `@arcward/worldgen`'s live registered generators with `@arcward/ui`'s curated
 * World Lab catalog metadata so newly registered generators automatically appear in World Lab.
 */
export function resolveLiveWorldLabGenerators(): readonly WorldLabGeneratorOption[] {
  const curatedById = new Map<string, WorldLabGeneratorOption>(
    WORLD_LAB_DEFAULT_GENERATORS.map((g) => [g.id, g]),
  );
  const live = listWorldGenerators();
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
    if (seen.has(gen.id)) continue;
    const curated = curatedById.get(gen.id);
    if (curated) {
      ordered.push(curated);
    } else {
      const capsOnly = gen.supportsEnds.length === 1 && gen.supportsEnds[0] === 'caps';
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
  const generators = opts.generators ?? resolveLiveWorldLabGenerators();
  let disposed = false;
  let offRing: (() => void) | undefined;

  const currentHref = (): string =>
    typeof window !== 'undefined' && window.location?.href
      ? window.location.href
      : '/r/amber-hollow?flags=world-lab';

  const publish = (open?: boolean) => {
    if (disposed || typeof document === 'undefined') return;
    const href = currentHref();
    const spec = app.spec;
    const specPhysics = spec
      ? {
          ...(spec.ends === 'caps' || spec.ends === 'rim' ? { ends: spec.ends } : {}),
          radiusM: spec.radiusM,
          widthM: spec.widthM,
          gravityG: spec.gravityG,
          spinMps: spec.spinMps,
          rotationS: spec.rotationS,
        }
      : undefined;
    const detail: WorldLabDetail = {
      active: true,
      ...(open !== undefined ? { open } : {}),
      currentHref: href,
      selection: parseWorldLabSelectionFromHref(href),
      generators,
      ...(specPhysics ? { specPhysics } : {}),
    };
    document.dispatchEvent(new CustomEvent<WorldLabDetail>(WORLD_LAB_EVENT, { detail }));
  };

  const onReady = () => {
    if (!disposed) publish();
  };

  const onApply = (ev: Event) => {
    if (disposed) return;
    const detail = (ev as CustomEvent<WorldLabApplyDetail | undefined>).detail;
    if (
      !detail ||
      typeof detail.url !== 'string' ||
      !detail.url.startsWith('/') ||
      detail.url.startsWith('//')
    ) {
      return;
    }
    obs.event('world_lab.launch', {
      preset: detail.selection?.preset ?? 'open-ring',
      ends: detail.selection?.ends ?? 'rim',
      bands: detail.selection?.bands ?? 1,
      generator: detail.selection?.generator ?? 'ring-v1',
      livingExplore: detail.selection?.livingExplore !== false,
    });
    if (opts.navigate) {
      opts.navigate(detail.url);
    } else if (typeof window !== 'undefined') {
      window.location.assign(detail.url);
    }
  };

  void app.started.then(
    (ok) => {
      if (!ok || disposed || typeof document === 'undefined') return;
      document.addEventListener(WORLD_LAB_READY_EVENT, onReady);
      document.addEventListener(WORLD_LAB_APPLY_EVENT, onApply);
      offRing = app.onRingChange?.(() => {
        if (!disposed) publish();
      });
      publish();
    },
    () => {
      // Optional World Lab flag; startup errors are handled by the shell.
    },
  );

  return () => {
    if (disposed) return;
    disposed = true;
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
