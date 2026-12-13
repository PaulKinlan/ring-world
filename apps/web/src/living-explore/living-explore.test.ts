// Deterministic unit & composition tests for `?flags=living-explore` (Living Explore v7).
import { parseFlags, type RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import livingExploreFlag, { LIVING_EXPLORE_FLAG } from '../flags/living-explore.ts';
import { allFlags, type FeatureFlag } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  attachLivingExploreDrawer,
  EXPLORE_MODES_CSS,
  isLivingExploreCleanViewActive,
  LIVING_EXPLORE_EVENT,
  type LivingExploreStatusDetail,
  shouldCloseExploreModesOnEscape,
  shouldIgnoreExploreModesHotkey,
} from './boot.ts';
import {
  applyLivingExploreConfigure,
  buildSpectacleThemeFlags,
  buildToggledLivingExploreFlags,
  buildToggledSpectacleGroupFlags,
  DEBUG_NOTABLE_FEATURES_FLAG,
  EXPLORE_MODE_CATEGORIES,
  EXPLORE_MODE_PRESETS,
  EXPLORE_PRESET_PACKS,
  filterExploreCategoriesByGroup,
  flagByName,
  isExploreModuleActive,
  LIVING_EXPLORE_DEFAULT_SPECTACLES,
  LIVING_EXPLORE_FLAGS,
  LIVING_EXPLORE_WORKER_FLAGS,
  resolveLivingExplorePlan,
  resolvePresetFlags,
  resolveVisibleExploreCategories,
  SPECTACLE_GROUP_FILTERS,
  SPECTACLE_THEMES,
} from './compose.ts';
import {
  classifyLivingExploreHabitat,
  hasCuratedLivingExploreGenerator,
  LIVING_EXPLORE_GENERATOR_PROFILES,
  listLivingExploreGeneratorIds,
  resolveLivingExploreOptionBPairs,
} from './habitat.ts';

function makeStubFlag(
  name: string,
  hooks: {
    configure?: (opts: AppOptions) => (() => void) | undefined;
    apply?: (app: App) => (() => void) | undefined;
  } = {},
): FeatureFlag {
  return {
    name,
    task: `stub-${name}`,
    turnsOn: `Stub flag ${name}`,
    ...(hooks.configure ? { configure: hooks.configure } : {}),
    ...(hooks.apply ? { apply: hooks.apply } : {}),
  };
}

function makeFakeApp(flags: readonly string[] = [LIVING_EXPLORE_FLAG]) {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  return {
    spec,
    address: { ring: 'amber-hollow', overrides: {}, flags: [...flags] },
    flags: [...flags],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
  } as unknown as App;
}

function makeStubDom(search = '?q=high&flags=living-explore') {
  const events: Array<{ type: string; detail: unknown }> = [];
  const winListeners = new Map<string, Map<(ev: unknown) => void, boolean>>();
  let removed = false;
  let triggerFocused = false;
  let hasOpenDialog = false;
  let hasAriaModal = false;
  let cleanViewRoot = false;
  let cleanViewHud = false;
  const clickHandlers = new Map<string, () => void>();
  let rootKeydownHandler: ((ev: unknown) => void) | null = null;
  const createdNodes: Array<{
    tag: string;
    id: string;
    className: string;
    textContent: string;
    hidden: boolean;
    dataset: Record<string, string>;
    attrs: Record<string, string>;
  }> = [];

  const makeEl = (tag: string) => {
    const node = {
      tag,
      id: '',
      type: '',
      className: '',
      textContent: '',
      hidden: false,
      dataset: {} as Record<string, string>,
      attrs: {} as Record<string, string>,
      children: [] as unknown[],
      setAttribute(k: string, v: string) {
        this.attrs[k] = v;
      },
      appendChild(child: unknown) {
        this.children.push(child);
        return child;
      },
      focus() {
        if (this.className.includes('__trigger')) {
          triggerFocused = true;
        }
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        if (tag === 'button' && type === 'click') {
          const key = this.dataset.preset
            ? `preset:${this.dataset.preset}`
            : this.dataset.flag
              ? `flag:${this.dataset.flag}`
              : this.dataset.spectacleGroup
                ? `group:${this.dataset.spectacleGroup}`
                : this.dataset.action
                  ? `action:${this.dataset.action}`
                  : 'trigger';
          clickHandlers.set(key, fn as () => void);
        } else if (tag === 'div' && type === 'keydown') {
          rootKeydownHandler = fn;
        }
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        if (tag === 'button' && type === 'click') {
          const key = this.dataset.preset
            ? `preset:${this.dataset.preset}`
            : this.dataset.flag
              ? `flag:${this.dataset.flag}`
              : this.dataset.spectacleGroup
                ? `group:${this.dataset.spectacleGroup}`
                : this.dataset.action
                  ? `action:${this.dataset.action}`
                  : 'trigger';
          if (clickHandlers.get(key) === fn) clickHandlers.delete(key);
        } else if (tag === 'div' && type === 'keydown' && rootKeydownHandler === fn) {
          rootKeydownHandler = null;
        }
      },
      remove() {
        if (this.className === 'aw-explore-modes') {
          removed = true;
        }
      },
    };
    createdNodes.push(node);
    return node;
  };

  const doc = {
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: {
      classList: { contains: (cls: string) => cleanViewRoot && cls === 'aw-clean' },
    },
    activeElement: null as unknown,
    querySelector: (sel: string) => {
      if (hasOpenDialog && sel.includes('dialog[open]')) return { tagName: 'DIALOG' };
      if (hasAriaModal && sel.includes('[aria-modal="true"]')) return { tagName: 'DIV' };
      if (cleanViewHud && sel.includes('.aw-ui.aw-clean')) return { tagName: 'DIV' };
      return null;
    },
    getElementById: (id: string) => createdNodes.find((n) => n.id === id) ?? null,
    createElement: (tag: string) => makeEl(tag),
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      events.push({ type: ev.type, detail: ev.detail });
      return true;
    },
  };

  const win = {
    location: {
      pathname: '/r/amber-hollow',
      search,
      hash: '#12.0,3.0',
    },
    addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      let map = winListeners.get(type);
      if (!map) {
        map = new Map();
        winListeners.set(type, map);
      }
      map.set(fn, Boolean(capture));
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean) {
      const map = winListeners.get(type);
      if (map && map.get(fn) === Boolean(capture)) {
        map.delete(fn);
      }
    },
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...over,
      };
      for (const fn of winListeners.get('keydown')?.keys() ?? []) fn(ev);
    },
  };

  return {
    doc,
    win,
    events,
    createdNodes,
    clickHandlers,
    winListeners,
    setHasOpenDialog(v: boolean) {
      hasOpenDialog = v;
    },
    setHasAriaModal(v: boolean) {
      hasAriaModal = v;
    },
    setCleanViewRoot(v: boolean) {
      cleanViewRoot = v;
    },
    setCleanViewHud(v: boolean) {
      cleanViewHud = v;
    },
    resetTriggerFocused() {
      triggerFocused = false;
    },
    dispatchRootKey(over: Record<string, unknown>) {
      let stoppedProp = false;
      const ev = {
        code: '',
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        stopPropagation() {
          stoppedProp = true;
        },
        ...over,
      };
      rootKeydownHandler?.(ev);
      return stoppedProp;
    },
    get isRemoved() {
      return removed;
    },
    get isTriggerFocused() {
      return triggerFocused;
    },
  };
}

describe('living-explore v7 (?flags=living-explore)', () => {
  it('stays opt-in, excludes debug notable-features & extra HUD clutter by default, and includes all 68 verified zero-HUD world-life & atmospheric spectacles', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(LIVING_EXPLORE_FLAG);
    expect(livingExploreFlag.name).toBe(LIVING_EXPLORE_FLAG);
    expect(allFlags().some((f) => f.name === LIVING_EXPLORE_FLAG)).toBe(true);
    expect(LIVING_EXPLORE_FLAGS.length).toBe(86);
    expect(new Set(LIVING_EXPLORE_FLAGS).size).toBe(LIVING_EXPLORE_FLAGS.length);
    expect(LIVING_EXPLORE_DEFAULT_SPECTACLES.length).toBe(68);
    expect(new Set(LIVING_EXPLORE_DEFAULT_SPECTACLES).size).toBe(68);
    expect(listWorldGenerators().length).toBeGreaterThanOrEqual(24);

    // #3119 Catch #3: debug cyan notable-features banner remains OFF by default.
    expect(LIVING_EXPLORE_FLAGS).not.toContain(DEBUG_NOTABLE_FEATURES_FLAG);

    // HUD tools stay opt-in inside drawer sections so default screen has 0 px HUD overlap.
    for (const optInHud of [
      'ring-atlas',
      'scenic-tour',
      'photo-studio',
      'ring-minimap',
      'field-guide',
      'soaring-hud',
      'sound-mixer',
      'audio-compass',
      'world-lab',
      'shared-directory',
      'agent-explorer',
      'mcp-connect',
      'perf-profiler',
    ]) {
      expect(LIVING_EXPLORE_FLAGS).not.toContain(optInHud);
    }

    // All 59 zero-HUD spectacles are worker flags, represented in EXPLORE_MODE_CATEGORIES with a
    // spectacleGroup, and strictly exclude competing web HUD flags.
    const categorizedSpectacles = new Map(
      EXPLORE_MODE_CATEGORIES.flatMap((c) => c.items).map((item) => [item.flag, item]),
    );
    for (const spectacle of LIVING_EXPLORE_DEFAULT_SPECTACLES) {
      expect(LIVING_EXPLORE_FLAGS).toContain(spectacle);
      expect(LIVING_EXPLORE_WORKER_FLAGS.has(spectacle)).toBe(true);
      const entry = categorizedSpectacles.get(spectacle);
      expect(entry, `Expected ${spectacle} in EXPLORE_MODE_CATEGORIES`).toBeDefined();
      expect(entry?.defaultInBundle).toBe(true);
      expect(entry?.spectacleGroup).toBeDefined();
    }

    for (const v6Flag of [
      'diamond-dust',
      'anticrepuscular-rays',
      'volcanic-embers',
      'zodiacal-band',
      'blossom-drift',
      'sea-phosphor',
      'halo-sundogs',
      'circumzenithal-arc',
      'cliff-spray',
      'noctilucent-clouds',
      'cloud-lightning',
      'river-rapids',
      'dune-saltation',
      'oneill-mirror-glint',
      'solar-corona',
      'glacier-calving',
      'arch-earthshine',
      'endcap-veil',
      'subsun-glint',
      'green-flash',
      'canyon-swifts',
      'alpine-spindrift',
      'axial-beams',
      'meadow-fireflies',
      'salt-mirage',
      'sun-pillars',
      'twilight-arch',
      'lagoon-shafts',
      'canopy-spores',
      'canyon-shimmer',
      'gegenschein',
      'eclipse-corona',
      'brash-ice',
      'builders-gate',
      'rim-launch-plumes',
      'orbital-relays',
      'migration-flocks',
      'rim-wall-plumes',
      'cloud-glories',
    ]) {
      expect(LIVING_EXPLORE_DEFAULT_SPECTACLES).toContain(v6Flag);
    }

    // Safe flagByName lookup excludes living-explore itself and skips unmerged flags cleanly.
    expect(flagByName(LIVING_EXPLORE_FLAG, allFlags())).toBeUndefined();
    expect(flagByName('photo-studio', allFlags())?.name).toBe('photo-studio');
    expect(flagByName('field-guide', allFlags())?.name).toBe('field-guide');
    expect(flagByName('nonexistent-future-flag', allFlags())).toBeUndefined();
  });

  it('composes all 85 curated flags, skips unregistered flags safely, honors no-/* and -/* opt-outs, and never duplicates', () => {
    const fullCatalog = LIVING_EXPLORE_FLAGS.map((name) => makeStubFlag(name));
    const fullPlan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), fullCatalog, [
      'render-terrain',
    ]);
    expect(fullPlan.activeNames).toEqual(LIVING_EXPLORE_FLAGS);
    expect(fullPlan.disabledNames).toEqual([]);
    expect(fullPlan.missingNames).toEqual([]);
    expect(fullPlan.addedWorkerFlags).toEqual(LIVING_EXPLORE_FLAGS);
    expect(fullPlan.delegatedWebFlags.map((f) => f.name)).toEqual(LIVING_EXPLORE_FLAGS);

    // Opt-out symmetry (`no-<flag>` and `-<flag>`) incl. weather-coupled & v4 zero-HUD spectacles.
    const optOutRequested = parseFlags(
      '?flags=living-explore,photo-mode,no-weather-coupled,no-audio-stings,-first-light,no-traversal-feel,no-sun-shafts,no-sky-flocks,-cloud-glory,no-geothermal-plumes',
    );
    const partialCatalog = LIVING_EXPLORE_FLAGS.filter((n) => n !== 'ui-tool-dock').map((n) =>
      makeStubFlag(n),
    );
    const optOutPlan = resolveLivingExplorePlan(optOutRequested, partialCatalog, [
      'render-terrain',
      'a11y-settings',
    ]);

    expect(optOutPlan.disabledNames).toEqual([
      'traversal-feel',
      'weather-coupled',
      'audio-stings',
      'first-light',
      'sun-shafts',
      'sky-flocks',
      'geothermal-plumes',
      'cloud-glory',
    ]);
    expect(optOutPlan.missingNames).toEqual(['ui-tool-dock']);
    expect(optOutPlan.activeNames).not.toContain('weather-coupled');
    expect(optOutPlan.activeNames).not.toContain('sun-shafts');
    expect(optOutPlan.activeNames).not.toContain('sky-flocks');
    expect(optOutPlan.activeNames).not.toContain('cloud-glory');
    expect(optOutPlan.activeNames).not.toContain('geothermal-plumes');
    expect(optOutPlan.addedWorkerFlags).not.toContain('photo-mode');
    expect(optOutPlan.addedWorkerFlags).not.toContain('a11y-settings');
    expect(new Set(optOutPlan.addedWorkerFlags).size).toBe(optOutPlan.addedWorkerFlags.length);

    // Live catalog activates all 86 flags on origin/main cleanly with zero missing flags.
    const livePlan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), allFlags());
    expect(livePlan.missingNames).toEqual([]);
    expect(livePlan.activeNames.length).toBe(86);
    expect(livePlan.activeNames).not.toContain(DEBUG_NOTABLE_FEATURES_FLAG);
    for (const workerOnly of LIVING_EXPLORE_WORKER_FLAGS) {
      expect(livePlan.activeNames).toContain(workerOnly);
      expect(livePlan.addedWorkerFlags).toContain(workerOnly);
    }
  });

  it('defines 4 one-click Preset Packs, 5 categorized sections & graceful flagByName skipping for unmerged flags', () => {
    expect(EXPLORE_PRESET_PACKS.map((p) => p.id)).toEqual([
      'cinematic-explore',
      'oneill-habitat-lab',
      'ai-explorers-shared',
      'photography-tour',
    ]);
    expect(EXPLORE_MODE_PRESETS.length).toBe(5);
    expect(EXPLORE_MODE_CATEGORIES.map((c) => c.id)).toEqual([
      'traversal-controls',
      'atmosphere-world',
      'photography-tour',
      'ai-habitats',
      'debug',
    ]);

    // Debug section keeps worldgen-notable-features opt-in.
    const debugCat = EXPLORE_MODE_CATEGORIES.find((c) => c.id === 'debug');
    const notableItem = debugCat?.items.find((i) => i.flag === DEBUG_NOTABLE_FEATURES_FLAG);
    expect(notableItem?.defaultInBundle).toBe(false);
    expect(notableItem?.debug).toBe(true);

    // Preset pack filtering gracefully skips unwired/unmerged flags while keeping registered flags.
    const photoTourPack = EXPLORE_PRESET_PACKS[3];
    expect(photoTourPack?.id).toBe('photography-tour');
    if (photoTourPack) {
      const partial = resolvePresetFlags(photoTourPack, [
        makeStubFlag('photo-studio'),
        makeStubFlag('scenic-tour'),
      ]);
      expect(partial).toEqual([
        'living-explore',
        'photo-studio',
        'scenic-tour',
        'arch-optics',
        'sun-shafts',
        'anticrepuscular-rays',
        'twilight-arch',
        'green-flash',
        'halo-sundogs',
        'subsun-glint',
        'shore-glow',
        'hero-landmarks',
        'valley-mist',
        'noctilucent',
        'cloud-glory',
        'cloud-glories',
        'sky-rainbow',
        'sun-glitter',
        'fog-bow',
        'lenticular-caps',
        'alpine-spindrift',
        'canopy-mist',
        'lagoon-shafts',
        'eclipse-corona',
        'canopy-spores',
        'canyon-shimmer',
      ]);
      const full = resolvePresetFlags(
        photoTourPack,
        photoTourPack.flags.filter((f) => f !== LIVING_EXPLORE_FLAG).map((f) => makeStubFlag(f)),
      );
      expect(full).toEqual(photoTourPack.flags);
    }

    // Category visibility filters via flagByName cleanly (never emits unwired placebo toggles).
    const filtered = resolveVisibleExploreCategories([
      makeStubFlag('controls-guide'),
      makeStubFlag('weather-coupled'),
      makeStubFlag('photo-studio'),
      makeStubFlag(DEBUG_NOTABLE_FEATURES_FLAG),
    ]);
    expect(filtered.map((c) => c.id)).toEqual([
      'traversal-controls',
      'atmosphere-world',
      'photography-tour',
      'debug',
    ]);
    expect(filtered[1]?.items.map((i) => i.flag)).toContain('weather-coupled');
    expect(filtered[1]?.items.map((i) => i.flag)).toContain('sky-flocks');
    expect(filtered[2]?.items.map((i) => i.flag)).toEqual(['photo-studio']);

    // Toggling bundle defaults (web + v4 worker spectacles) vs opt-in HUD tools.
    expect(buildToggledLivingExploreFlags(['living-explore'], 'weather-coupled', true)).toEqual([
      'living-explore',
      'no-weather-coupled',
    ]);
    expect(buildToggledLivingExploreFlags(['living-explore'], 'sun-shafts', true)).toEqual([
      'living-explore',
      'no-sun-shafts',
    ]);
    expect(buildToggledLivingExploreFlags(['living-explore'], 'sky-flocks', true)).toEqual([
      'living-explore',
      'no-sky-flocks',
    ]);
    expect(
      buildToggledLivingExploreFlags(
        ['living-explore', 'no-weather-coupled'],
        'weather-coupled',
        false,
      ),
    ).toEqual(['living-explore']);
    expect(buildToggledLivingExploreFlags(['living-explore'], 'photo-studio', false)).toEqual([
      'living-explore',
      'photo-studio',
    ]);

    // v5 spectacle quick-group filtering & batch group toggle.
    expect(SPECTACLE_GROUP_FILTERS.map((g) => g.id)).toEqual([
      'all',
      'sky-optics',
      'ocean-coast',
      'terrain-flora',
      'habitat',
    ]);
    const oceanFiltered = filterExploreCategoriesByGroup(
      resolveVisibleExploreCategories(allFlags()),
      'ocean-coast',
    );
    expect(oceanFiltered.length).toBe(1);
    expect(oceanFiltered[0]?.items.map((i) => i.flag)).toContain('reef-shoals');
    expect(oceanFiltered[0]?.items.map((i) => i.flag)).toContain('kelp-forest');
    expect(oceanFiltered[0]?.items.map((i) => i.flag)).toContain('water-caustics');
    expect(oceanFiltered[0]?.items.map((i) => i.flag)).toContain('lagoon-shafts');
    expect(oceanFiltered[0]?.items.map((i) => i.flag)).toContain('coastal-surf');
    expect(oceanFiltered[0]?.items.map((i) => i.flag)).toContain('sun-glitter');
    expect(
      buildToggledSpectacleGroupFlags(
        ['living-explore'],
        ['reef-shoals', 'kelp-forest', 'water-caustics', 'coastal-surf'],
        false,
      ),
    ).toEqual([
      'living-explore',
      'no-reef-shoals',
      'no-kelp-forest',
      'no-water-caustics',
      'no-coastal-surf',
    ]);
    expect(
      buildToggledSpectacleGroupFlags(
        [
          'living-explore',
          'no-reef-shoals',
          'no-kelp-forest',
          'no-water-caustics',
          'no-coastal-surf',
        ],
        ['reef-shoals', 'kelp-forest', 'water-caustics', 'coastal-surf'],
        true,
      ),
    ).toEqual(['living-explore']);

    // v8 curated Spectacle Themes (`All Living` + 6 focused themes incl. Orbital & Rim Megastructures).
    expect(SPECTACLE_THEMES.map((t) => t.id)).toEqual([
      'all-living',
      'oneill-solar-optics',
      'aurora-night-sky',
      'ocean-coastal-life',
      'alpine-glacial-volcanic',
      'coral-lagoon-woodland',
      'orbital-rim-megastructures',
    ]);
    for (const theme of SPECTACLE_THEMES) {
      expect(new Set(theme.spectacles).size).toBe(theme.spectacles.length);
      for (const spec of theme.spectacles) {
        expect(LIVING_EXPLORE_DEFAULT_SPECTACLES).toContain(spec);
      }
    }
    const oceanThemeFlags = buildSpectacleThemeFlags(
      [
        'living-explore',
        'photo-studio',
        'no-reef-shoals',
        'no-kelp-forest',
        'no-water-caustics',
        'no-coastal-surf',
      ],
      'ocean-coastal-life',
    );
    expect(oceanThemeFlags).toContain('living-explore');
    expect(oceanThemeFlags).toContain('photo-studio');
    expect(oceanThemeFlags).not.toContain('no-reef-shoals');
    expect(oceanThemeFlags).not.toContain('no-kelp-forest');
    expect(oceanThemeFlags).not.toContain('no-water-caustics');
    expect(oceanThemeFlags).not.toContain('no-coastal-surf');
    expect(oceanThemeFlags).not.toContain('no-lagoon-shafts');
    expect(oceanThemeFlags).not.toContain('no-brash-ice');
    expect(oceanThemeFlags).toContain('no-volcanic-embers');
    expect(oceanThemeFlags).toContain('no-oneill-mirror-glint');

    const coralWoodlandFlags = buildSpectacleThemeFlags(
      [
        'living-explore',
        'no-lagoon-shafts',
        'no-reef-shoals',
        'no-kelp-forest',
        'no-canopy-spores',
      ],
      'coral-lagoon-woodland',
    );
    expect(coralWoodlandFlags).toContain('living-explore');
    expect(coralWoodlandFlags).not.toContain('no-lagoon-shafts');
    expect(coralWoodlandFlags).not.toContain('no-reef-shoals');
    expect(coralWoodlandFlags).not.toContain('no-kelp-forest');
    expect(coralWoodlandFlags).not.toContain('no-water-caustics');
    expect(coralWoodlandFlags).not.toContain('no-canopy-spores');
    expect(coralWoodlandFlags).not.toContain('no-canyon-shimmer');
    expect(coralWoodlandFlags).toContain('no-gegenschein');
    expect(coralWoodlandFlags).toContain('no-eclipse-corona');

    const orbitalThemeFlags = buildSpectacleThemeFlags(
      ['living-explore', 'no-builders-gate', 'no-orbital-relays'],
      'orbital-rim-megastructures',
    );
    expect(orbitalThemeFlags).not.toContain('no-builders-gate');
    expect(orbitalThemeFlags).not.toContain('no-rim-launch-plumes');
    expect(orbitalThemeFlags).not.toContain('no-rim-wall-plumes');
    expect(orbitalThemeFlags).not.toContain('no-orbital-relays');
    expect(orbitalThemeFlags).not.toContain('no-cloud-glories');
    expect(orbitalThemeFlags).toContain('no-sand-devils');

    const allLivingFlags = buildSpectacleThemeFlags(oceanThemeFlags, 'all-living');
    expect(allLivingFlags).toContain('living-explore');
    expect(allLivingFlags).toContain('photo-studio');
    expect(allLivingFlags.some((f) => f.startsWith('no-'))).toBe(false);
  });

  it('delegates configure() to composed web flags with zero duplicates and reverse-order teardown', () => {
    const order: string[] = [];
    const catalog: FeatureFlag[] = [
      makeStubFlag('photo-mode', {
        configure: (o) => {
          order.push('cfg:photo-mode');
          o.workerFlags = [...(o.workerFlags ?? []), 'photo-extra'];
          return () => order.push('stop:photo-mode');
        },
      }),
      makeStubFlag('a11y-settings', {
        configure: () => {
          order.push('cfg:a11y-settings');
          return () => order.push('stop:a11y-settings');
        },
      }),
      makeStubFlag('flag-hub', {
        configure: () => {
          order.push('cfg:flag-hub');
          throw new Error('child boom');
        },
      }),
    ];

    const opts = {
      location: { pathname: '/r/amber-hollow', search: '?flags=living-explore', hash: '' },
      workerFlags: ['render-terrain'],
    } as unknown as AppOptions;

    const stop = applyLivingExploreConfigure(opts, catalog);
    expect(order).toEqual(['cfg:a11y-settings', 'cfg:flag-hub', 'cfg:photo-mode']);
    expect(opts.workerFlags).toContain('render-terrain');
    expect(opts.workerFlags).toContain('traversal-feel');
    expect(opts.workerFlags).toContain('arch-optics');
    expect(opts.workerFlags).toContain('sun-shafts');
    expect(opts.workerFlags).toContain('shore-glow');
    expect(opts.workerFlags).toContain('hero-landmarks');
    expect(opts.workerFlags).toContain('sky-flocks');
    expect(opts.workerFlags).toContain('sea-traffic');
    expect(opts.workerFlags).toContain('coastal-surf');
    expect(opts.workerFlags).toContain('habitat-lights');
    expect(opts.workerFlags).toContain('geothermal-plumes');
    expect(opts.workerFlags).toContain('valley-mist');
    expect(opts.workerFlags).toContain('ice-halo');
    expect(opts.workerFlags).toContain('galactic-band');
    expect(opts.workerFlags).toContain('noctilucent');
    expect(opts.workerFlags).toContain('cloud-glory');
    expect(opts.workerFlags).toContain('sky-rainbow');
    expect(opts.workerFlags).toContain('cloud-virga');
    expect(opts.workerFlags).toContain('reef-shoals');
    expect(opts.workerFlags).toContain('airglow-limb');
    expect(opts.workerFlags).toContain('wingtip-trails');
    expect(opts.workerFlags).toContain('water-caustics');
    expect(opts.workerFlags).toContain('sand-devils');
    expect(opts.workerFlags).toContain('nacreous-clouds');
    expect(opts.workerFlags).toContain('iceberg-drift');
    expect(opts.workerFlags).toContain('lenticular-caps');
    expect(opts.workerFlags).toContain('cylinder-cityglow');
    expect(opts.workerFlags).toContain('kelp-forest');
    expect(opts.workerFlags).toContain('sun-glitter');
    expect(opts.workerFlags).toContain('fog-bow');
    expect(opts.workerFlags).toContain('canopy-mist');
    expect(opts.workerFlags).toContain('lagoon-shafts');
    expect(opts.workerFlags).toContain('canopy-spores');
    expect(opts.workerFlags).toContain('canyon-shimmer');
    expect(opts.workerFlags).toContain('gegenschein');
    expect(opts.workerFlags).toContain('eclipse-corona');
    expect(opts.workerFlags).toContain('brash-ice');
    expect(opts.workerFlags).toContain('builders-gate');
    expect(opts.workerFlags).toContain('rim-launch-plumes');
    expect(opts.workerFlags).toContain('orbital-relays');
    expect(opts.workerFlags).toContain('migration-flocks');
    expect(opts.workerFlags).toContain('rim-wall-plumes');
    expect(opts.workerFlags).toContain('cloud-glories');
    expect(new Set(opts.workerFlags).size).toBe(opts.workerFlags?.length);

    stop();
    stop();
    expect(order.slice(3)).toEqual(['stop:photo-mode', 'stop:a11y-settings']);
  });

  it('mounts #5106-clean Living Explore v7 drawer with 4 Preset Packs, 6 Themes, Copy Link, #2495 fixes & Escape yielding to open <dialog>', async () => {
    const app = makeFakeApp();
    const dom = makeStubDom();
    const navigated: string[] = [];
    const plan = resolveLivingExplorePlan(parseFlags('?flags=living-explore'), allFlags());

    const ctrl = attachLivingExploreDrawer(app, plan, {
      doc: dom.doc as unknown as Document,
      win: dom.win as unknown as Window,
      registeredFlags: allFlags(),
      navigate: (url) => navigated.push(url),
    });

    expect(ctrl.open).toBe(false);
    expect(Array.from(dom.winListeners.get('keydown')?.values() ?? [])).toEqual([true]);

    // Click trigger opens drawer; Escape yields to <dialog open>, [aria-modal="true"], IME, Clean View & editable inputs.
    dom.clickHandlers.get('trigger')?.();
    expect(ctrl.open).toBe(true);
    dom.setHasOpenDialog(true);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(true);
    dom.setHasOpenDialog(false);

    dom.setHasAriaModal(true);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(true);
    dom.setHasAriaModal(false);

    dom.setCleanViewRoot(true);
    dom.resetTriggerFocused();
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(true);
    expect(dom.isTriggerFocused).toBe(false);
    dom.setCleanViewRoot(false);

    dom.setCleanViewHud(true);
    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(true);
    dom.setCleanViewHud(false);

    dom.win.dispatchKey({ code: 'Escape', isComposing: true });
    dom.win.dispatchKey({ code: 'Escape', keyCode: 229 });
    dom.win.dispatchKey({ code: 'Escape', repeat: true });
    dom.win.dispatchKey({ code: 'Escape', shiftKey: true });
    dom.win.dispatchKey({
      code: 'Escape',
      composedPath: () => [{ tagName: 'INPUT', type: 'text' }] as unknown as EventTarget[],
    });
    dom.doc.activeElement = { tagName: 'TEXTAREA' };
    dom.win.dispatchKey({ code: 'Escape' });
    dom.doc.activeElement = null;
    expect(ctrl.open).toBe(true);

    dom.win.dispatchKey({ code: 'Escape' });
    expect(ctrl.open).toBe(false);
    expect(dom.isTriggerFocused).toBe(true);

    // Alt+Shift+L toggles open.
    dom.win.dispatchKey({ code: 'KeyL', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);

    // All 7 sections rendered (Spectacle Themes + Preset Packs + 5 categorized sections).
    const sectionNodes = dom.createdNodes.filter((n) => n.tag === 'section');
    expect(sectionNodes.map((n) => n.dataset.section || n.dataset.category)).toEqual([
      'spectacle-themes',
      'preset-packs',
      'traversal-controls',
      'atmosphere-world',
      'photography-tour',
      'ai-habitats',
      'debug',
    ]);

    // Debug notable-features starts OFF; toggling adds it cleanly.
    const notableBtn = dom.createdNodes.find(
      (n) => n.tag === 'button' && n.dataset.flag === DEBUG_NOTABLE_FEATURES_FLAG,
    );
    expect(notableBtn?.attrs.role).toBe('switch');
    expect(notableBtn?.attrs['aria-checked']).toBe('false');
    expect(
      isExploreModuleActive(DEBUG_NOTABLE_FEATURES_FLAG, plan, parseFlags('?flags=living-explore')),
    ).toBe(false);

    // Selecting Photography & Tour preset preserves /r/amber-hollow, ?q=high, and #12.0,3.0.
    const photoUrl = ctrl.selectPreset('photography-tour');
    expect(photoUrl).toContain('/r/amber-hollow');
    expect(photoUrl).toContain('q=high');
    expect(photoUrl).toContain('photo-studio');
    expect(photoUrl).toContain('scenic-tour');
    expect(photoUrl).toContain('ring-atlas');
    expect(photoUrl?.endsWith('#12.0,3.0')).toBe(true);

    // Selecting Bare Minimal removes flags cleanly while preserving q=high.
    const bareUrl = ctrl.selectPreset('bare-minimal');
    expect(bareUrl).not.toContain('flags=');
    expect(bareUrl).toContain('q=high');
    expect(navigated.length).toBe(2);

    // v5 quick-group filter pills switch active group & 1-click Mute Group emits no-<flag> opt-outs.
    expect(ctrl.activeGroup).toBe('all');
    ctrl.setActiveGroup('ocean-coast');
    expect(ctrl.activeGroup).toBe('ocean-coast');
    const mutedOceanUrl = ctrl.toggleActiveGroup();
    expect(mutedOceanUrl).toContain('no-reef-shoals');
    expect(mutedOceanUrl).toContain('no-kelp-forest');
    expect(mutedOceanUrl).toContain('no-water-caustics');
    expect(mutedOceanUrl).toContain('no-coastal-surf');
    expect(mutedOceanUrl).toContain('no-sun-glitter');
    ctrl.setActiveGroup('all');
    expect(ctrl.activeGroup).toBe('all');

    // Hotkey guard, capture-Escape guard & root keydown isolation checks.
    const mkKey = (over: Record<string, unknown> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: true,
        code: 'KeyL',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;
    expect(shouldIgnoreExploreModesHotkey(mkKey(), dom.doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreExploreModesHotkey(mkKey({ altKey: false }), dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreExploreModesHotkey(mkKey({ isComposing: true }), dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreExploreModesHotkey(mkKey({ keyCode: 229 }), dom.doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreExploreModesHotkey(
        mkKey({ composedPath: () => [{ tagName: 'INPUT', type: 'text' }] }),
        dom.doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldCloseExploreModesOnEscape(
        mkKey({ code: 'Escape', altKey: false, shiftKey: false }),
        dom.doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldCloseExploreModesOnEscape(
        mkKey({ code: 'Escape', altKey: false, shiftKey: false, keyCode: 229 }),
        dom.doc as unknown as Document,
      ),
    ).toBe(false);
    expect(dom.dispatchRootKey({ code: 'KeyW' })).toBe(true);
    expect(dom.dispatchRootKey({ code: 'Escape' })).toBe(false);
    expect(dom.dispatchRootKey({ code: 'KeyH' })).toBe(false);
    expect(dom.dispatchRootKey({ code: 'KeyL', altKey: true, shiftKey: true })).toBe(false);

    // `#5106` CSS hygiene + `#2495` Share/Saved clearance check (`top: 12px; right: 168px`).
    const styleNode = dom.createdNodes.find((n) => n.tag === 'style');
    expect(styleNode?.textContent).not.toContain('!important');
    expect(styleNode?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleNode?.textContent).toContain('html.aw-clean .aw-explore-modes');
    expect(styleNode?.textContent).toContain('body.aw-clean .aw-explore-modes');
    expect(styleNode?.textContent).toContain('body:has(.aw-ui.aw-clean)');
    expect(styleNode?.textContent).toContain('forced-colors: active');
    expect(styleNode?.textContent).toContain('background: ButtonFace;');
    expect(styleNode?.textContent).toContain('color: ButtonText;');
    expect(styleNode?.textContent).toContain('color: GrayText;');
    expect(styleNode?.textContent).toContain('opacity: 1;');
    expect(styleNode?.textContent).toContain(':hover:not(:disabled)');
    expect(styleNode?.textContent).toContain('outline: 2px solid Highlight;');

    // v8: 26-generator biome parity, future 27+ fallback, defaulted Option B 3L+3W & body.aw-clean parity.
    expect(listLivingExploreGeneratorIds().length).toBe(27);
    expect(Object.keys(LIVING_EXPLORE_GENERATOR_PROFILES).length).toBe(27);
    for (const g of listWorldGenerators()) {
      const hab = classifyLivingExploreHabitat({ ends: 'rim', bands: 0, generator: g.id });
      expect(hab.generatorId).toBe(g.id);
      expect(hab.biomeLabel.length).toBeGreaterThan(2);
    }
    expect(
      classifyLivingExploreHabitat({ ends: 'rim', bands: 0, generator: 'bioluminescent-fjords-v1' })
        .recommendedTheme,
    ).toBe('aurora-night-sky');
    expect(
      classifyLivingExploreHabitat({ ends: 'rim', bands: 0, generator: 'redwood-calderas-v1' })
        .recommendedTheme,
    ).toBe('coral-lagoon-woodland');
    expect(
      classifyLivingExploreHabitat({
        ends: 'rim',
        bands: 0,
        generator: 'unregistered-future-biome-v9',
      }).biomeLabel,
    ).toBe('Unregistered Future Biome');

    const banded = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const omittedBands: RingSpec = { ...banded, bands: undefined, generator: 'oneill-banded-v1' };
    expect(resolveLivingExploreOptionBPairs(banded)).toBe(3);
    expect(resolveLivingExploreOptionBPairs({ ...banded, bands: 3 })).toBe(3);
    expect(resolveLivingExploreOptionBPairs(omittedBands)).toBe(3);
    // Explicit Option A (bands: 1) or open ring (ends: 'rim') must resolve to 0 pairs even on oneill-banded-v1.
    expect(
      resolveLivingExploreOptionBPairs({ ...banded, bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveLivingExploreOptionBPairs({
        ...banded,
        ends: 'rim',
        bands: 6,
        generator: 'oneill-banded-v1',
      }),
    ).toBe(0);
    expect(hasCuratedLivingExploreGenerator('bioluminescent-fjords-v1')).toBe(true);
    expect(hasCuratedLivingExploreGenerator('redwood-calderas-v1')).toBe(true);
    expect(hasCuratedLivingExploreGenerator('constructor')).toBe(false);
    expect(hasCuratedLivingExploreGenerator('toString')).toBe(false);
    expect(classifyLivingExploreHabitat(omittedBands)).toMatchObject({
      isOptionB: true,
      optionBPairs: 3,
      summaryLabel: "O'Neill Banded 3L+3W · 3L+3W",
    });

    const bodyCleanDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(isLivingExploreCleanViewActive(bodyCleanDoc)).toBe(true);
    expect(
      shouldCloseExploreModesOnEscape(
        mkKey({ code: 'Escape', altKey: false, shiftKey: false }),
        bodyCleanDoc,
      ),
    ).toBe(false);
    expect(EXPLORE_MODES_CSS).not.toContain('!important');
    expect(ctrl.getHabitatSummary().summaryLabel).toContain('Open Ring');
    // v9 bare-/ full 4-panel .aw-top-right stack clearance (Share, Help, Options, Tool Dock) + mobile 600px clamp + 4-selector Clean View.
    expect(styleNode?.textContent).toContain('top: 60px;');
    expect(styleNode?.textContent).toContain('right: 12px;');
    expect(styleNode?.textContent).toContain('@media (max-width: 600px)');
    expect(styleNode?.textContent).toContain('.aw-ui.aw-clean .aw-explore-modes');
    expect(styleNode?.textContent).toContain(
      ':where(body:has(.aw-p-help:not([hidden])):has(.aw-p-options:not([hidden])):has(.aw-p-tool-dock:not([hidden]))) .aw-explore-modes',
    );
    expect(styleNode?.textContent).toContain('top: 204px;');

    // v6 selectTheme & copyShareUrl controller methods.
    const copiedUrls: string[] = [];
    const copyCtrl = attachLivingExploreDrawer(app, plan, {
      doc: dom.doc as unknown as Document,
      win: {
        ...dom.win,
        location: {
          origin: 'https://arcward.app',
          pathname: '/r/amber-hollow',
          search: '?flags=living-explore',
          hash: '',
        },
      } as unknown as Window,
      registeredFlags: allFlags(),
      navigate: (u) => navigated.push(u),
      copyText: async (text) => {
        copiedUrls.push(text);
      },
    });
    const themeUrl = copyCtrl.selectTheme('oneill-solar-optics');
    expect(themeUrl).toContain('living-explore');
    expect(themeUrl).toContain('no-volcanic-embers');
    expect(themeUrl).not.toContain('no-oneill-mirror-glint');

    expect(await copyCtrl.copyShareUrl()).toBe(true);
    expect(copiedUrls).toHaveLength(1);
    expect(copiedUrls[0]).toContain('https://arcward.app/r/amber-hollow');
    expect(copiedUrls[0]).toContain('flags=living-explore');
    copyCtrl.stop();

    // v10: case-insensitive curated generator lookup, array spec/opts guards, 100dvw/100dvh CSS, and safe origin validation.
    const mixedCaseProfile = classifyLivingExploreHabitat({
      ...app.spec,
      generator: '  REDWOOD-CALDERAS-V1  ',
    } as unknown as RingSpec);
    expect(mixedCaseProfile.generatorId).toBe('redwood-calderas-v1');
    expect(mixedCaseProfile.biomeLabel).toBe(
      LIVING_EXPLORE_GENERATOR_PROFILES['redwood-calderas-v1']?.biomeLabel,
    );
    expect(resolveLivingExploreOptionBPairs([] as unknown as RingSpec)).toBe(0);
    expect(classifyLivingExploreHabitat([] as unknown as RingSpec).generatorId).toBe('ring-v1');

    expect(EXPLORE_MODES_CSS).toContain('calc(100dvw - 24px)');
    expect(EXPLORE_MODES_CSS).toContain('calc(100dvh - 160px)');
    expect(EXPLORE_MODES_CSS).not.toContain('100vw');
    expect(EXPLORE_MODES_CSS).not.toContain('100vh');

    const badOriginUrls: string[] = [];
    const badOriginCtrl = attachLivingExploreDrawer(app, plan, {
      doc: dom.doc as unknown as Document,
      win: {
        ...dom.win,
        location: {
          origin: 'javascript:alert(1)',
          pathname: '/r/amber-hollow',
          search: '?flags=living-explore',
          hash: '',
        },
      } as unknown as Window,
      registeredFlags: allFlags(),
      copyText: async (text) => {
        badOriginUrls.push(text);
      },
    });
    expect(await badOriginCtrl.copyShareUrl()).toBe(true);
    expect(badOriginUrls[0]).toMatch(/^https:\/\/arcward\.app\/r\/amber-hollow/);
    badOriginCtrl.stop();

    expect(() => {
      const safeNullCtrl = attachLivingExploreDrawer(
        app,
        plan,
        null as unknown as Parameters<typeof attachLivingExploreDrawer>[2],
      );
      safeNullCtrl.stop();
    }).not.toThrow();

    ctrl.stop();
    expect(dom.isRemoved).toBe(true);
    expect(dom.winListeners.get('keydown')?.size).toBe(0);
    const stopped = [...dom.events].reverse().find((e) => e.type === LIVING_EXPLORE_EVENT)
      ?.detail as LivingExploreStatusDetail;
    expect(stopped.active).toBe(false);
  });
});
