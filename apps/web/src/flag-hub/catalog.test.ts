// Verification tests covering live Flag Hub catalog discovery and zero default `/` overhead (Refs #1413, #1793).
import { parseFlags } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import {
  applyPresetToFlags,
  FLAG_HUB_CATALOG,
  FLAG_HUB_PRESETS,
  matchingPresetId,
  normalizeFlagHubDetail,
} from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flagHubFlag, { FLAG_HUB_FLAG } from '../flags/flag-hub.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import {
  BARE_ROOT_LAZY_WORKER_FLAGS,
  resolveSkeletonDefaultFlags,
  SKELETON_DEFAULT_FLAGS,
} from '../skeleton/wire.ts';
import { attachFlagHub } from './boot.ts';
import {
  buildWebEntries,
  EXPERIENCE_BUNDLE_PRESETS,
  hasCuratedFlagHubDescription,
  MILESTONE_SHOWCASE_BUNDLES,
  WAVE_600_700_RENDER_SPECTACLE_ENTRIES,
  WEB_FLAG_HUB_CONTROLS,
  WEB_FLAG_HUB_ENTRIES,
  WEB_FLAG_HUB_PRESETS,
} from './presets.ts';
import { FLAG_HUB_SEARCH_CSS, filterFlagHubEntries } from './search.ts';
import { FLAG_HUB_EVENT, type FlagHubDetail } from './types.ts';

function makeStubDocAndWin(search = '?flags=flag-hub,fauna') {
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const emitted: Array<{ type: string; detail: unknown }> = [];

  const doc = {
    documentElement: { classList: { contains: () => false } },
    activeElement: null,
    querySelector: () => null,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type: string; detail?: unknown }) {
      emitted.push({ type: ev.type, detail: ev.detail });
      const set = docListeners.get(ev.type);
      if (set) for (const fn of set) fn(ev);
      return true;
    },
  };

  const win = {
    location: { pathname: '/r/amber-reach', search, hash: '' },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
  };

  return { doc, win, emitted };
}

function makeFakeApp(flags = [FLAG_HUB_FLAG, 'fauna']): App {
  const { spec } = ringSpecFromName('amber-reach');
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags },
    flags,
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

describe('flag-hub catalog & default-off guard (#1793)', () => {
  it('every flag returned by allFlags() has valid unique metadata and is hydrated by attachFlagHub', async () => {
    const registered = allFlags();
    expect(registered.length).toBeGreaterThan(0);

    const seenNames = new Set<string>();
    for (const entry of registered) {
      expect(entry.name.trim().length).toBeGreaterThan(0);
      expect(entry.task.trim().length).toBeGreaterThan(0);
      expect(entry.turnsOn.trim().length).toBeGreaterThan(0);
      expect(seenNames.has(entry.name)).toBe(false);
      seenNames.add(entry.name);
    }
    expect(seenNames.has(FLAG_HUB_FLAG)).toBe(true);

    const { doc, win, emitted } = makeStubDocAndWin('?flags=flag-hub,fauna');
    const ctrl = attachFlagHub(makeFakeApp([FLAG_HUB_FLAG, 'fauna']), {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
    });

    // Wait for dynamic import('../skeleton/flags.ts') inside attachFlagHub to settle.
    let latestDetail: FlagHubDetail | undefined;
    await vi.waitFor(() => {
      const candidate = [...emitted].reverse().find((e) => e.type === FLAG_HUB_EVENT)?.detail as
        | FlagHubDetail
        | undefined;
      // Page flag files plus render passes that have no page file.
      expect(candidate?.availableFlags?.length).toBeGreaterThan(registered.length);
      latestDetail = candidate;
    }, 20_000);

    expect(latestDetail).toBeDefined();
    const items = latestDetail?.availableFlags ?? [];
    const itemByName = new Map(items.map((item) => [item.name, item]));
    expect(itemByName.size).toBe(items.length);
    // A render-only pass is listed, and one that is on by default shows as on.
    expect(itemByName.get('ice-halo')?.active).toBe(false);
    expect(itemByName.get('green-flash')?.active).toBe(true);
    expect(itemByName.get('render-post')?.active).toBe(true);
    const defaultsOn = new Set(resolveSkeletonDefaultFlags(new Set()));

    for (const reg of registered) {
      const surfaced = itemByName.get(reg.name);
      expect(surfaced).toBeDefined();
      expect(surfaced?.task).toBe(reg.task);
      expect(surfaced?.turnsOn).toBe(reg.turnsOn);
      expect(surfaced?.turnsOn.trim().length).toBeGreaterThan(0);
      expect(surfaced?.active).toBe(
        reg.name === FLAG_HUB_FLAG ||
          reg.name === 'fauna' ||
          reg.defaultEnabled === true ||
          defaultsOn.has(reg.name) ||
          (BARE_ROOT_LAZY_WORKER_FLAGS as readonly string[]).includes(reg.name),
      );
    }

    ctrl.stop();
  });

  it('is on with a bare link (Paul, 2026-12-11), costs nothing before apply(), and no-flag-hub hides it', () => {
    // Not a worker flag: it is a page file with `defaultEnabled`, so workers never see it.
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(FLAG_HUB_FLAG);
    expect(flagHubFlag.defaultEnabled).toBe(true);

    const resolved = resolveSkeletonDefaultFlags(parseFlags(''));
    expect(flagsOn(resolved, allFlags()).some((f) => f.name === FLAG_HUB_FLAG)).toBe(true);
    const off = parseFlags('?flags=no-flag-hub');
    expect(
      flagsOn([...off, ...resolveSkeletonDefaultFlags(off)], allFlags()).some(
        (f) => f.name === FLAG_HUB_FLAG,
      ),
    ).toBe(false);

    // Flag registration runs zero pre-boot configure() work and only lazy-imports on apply().
    expect(flagHubFlag.configure).toBeUndefined();
  });

  it('verifies all Flag Hub showcase presets, catalog entries, and hotkey flags exist in allFlags()', () => {
    const registeredNames = new Set(allFlags().map((f) => f.name));
    for (const entry of FLAG_HUB_CATALOG) {
      expect(registeredNames.has(entry.id)).toBe(true);
    }
    for (const preset of FLAG_HUB_PRESETS) {
      for (const flagName of preset.flags) {
        expect(registeredNames.has(flagName)).toBe(true);
      }
    }
    const defaultControls = normalizeFlagHubDetail({ visible: true }).controls;
    for (const ctrl of defaultControls) {
      if (ctrl.flag !== undefined) {
        expect(registeredNames.has(ctrl.flag)).toBe(true);
      }
    }
  });

  it('covers all 15 live M2-M6 showcase flags with curated entries, controls, flycycle-flight & tonight-showcase presets', () => {
    const registered = allFlags();
    const registeredNames = new Set(registered.map((f) => f.name));
    const liveEntries = buildWebEntries(registered);
    const entryById = new Map(liveEntries.map((e) => [e.id, e]));
    const controlFlags = new Set(WEB_FLAG_HUB_CONTROLS.map((c) => c.flag).filter(Boolean));

    // Every registered web flag has either a curated entry or an auto-synthesized Flag Hub entry
    // from allFlags(), avoiding a hand-edited central registry (Rule 8).
    for (const name of registeredNames) {
      const entry = entryById.get(name);
      expect(entry, `missing WEB_FLAG_HUB_ENTRIES for ${name}`).toBeDefined();
      expect(entry?.description.trim().length).toBeGreaterThan(0);
    }

    // Curated baseline entries stay intact on WEB_FLAG_HUB_ENTRIES.
    expect(WEB_FLAG_HUB_ENTRIES.some((e) => e.id === FLAG_HUB_FLAG)).toBe(true);

    // Future auto-discovered flags and uncurated flags synthesize clean fallback entries without
    // modifying presets.ts, while preserving curated entries.
    const synthesized = buildWebEntries([
      {
        name: 'synthetic-future-flag',
        task: 'feat-synthetic-future-flag',
        turnsOn: 'Synthetic future flag panel',
      },
      {
        name: 'craft',
        task: 'ui-craft',
        turnsOn: 'Should not clobber curated craft description',
      },
    ]);
    const synthEntry = synthesized.find((e) => e.id === 'synthetic-future-flag');
    expect(synthEntry).toEqual({
      id: 'synthetic-future-flag',
      label: 'Synthetic Future Flag',
      milestone: 'other',
      description: 'Synthetic future flag panel',
    });
    const curatedCraft = synthesized.find((e) => e.id === 'craft');
    expect(curatedCraft?.description).not.toBe('Should not clobber curated craft description');

    // All existing upstream preset IDs stay preserved alongside the dedicated flycycle-flight bundle.
    const webPresetIds = new Set(WEB_FLAG_HUB_PRESETS.map((p) => p.id));
    for (const base of FLAG_HUB_PRESETS) {
      expect(webPresetIds.has(base.id)).toBe(true);
    }
    expect(webPresetIds.has('flycycle-flight')).toBe(true);

    for (const preset of WEB_FLAG_HUB_PRESETS) {
      for (const f of preset.flags) {
        expect(registeredNames.has(f)).toBe(true);
        expect(entryById.has(f)).toBe(true);
      }
      const next = applyPresetToFlags([FLAG_HUB_FLAG], preset, {
        keepHubFlag: true,
        catalog: liveEntries,
      });
      expect(matchingPresetId(next, WEB_FLAG_HUB_PRESETS)).toBe(preset.id);
    }

    const tonight = WEB_FLAG_HUB_PRESETS.find((p) => p.id === 'tonight-showcase');
    expect(tonight).toBeDefined();
    for (const m26Flag of [
      'digging',
      'underground-caves',
      'terminator-weather',
      'models',
      'craft',
      'signal-cairns',
      'echo-stones',
      'transit',
      'system-space',
      'ring-thermals',
      'world-markings',
      'building',
      'fauna',
      'ecology',
      'survival',
    ]) {
      expect(registeredNames.has(m26Flag)).toBe(true);
      expect(controlFlags.has(m26Flag), `missing control guide for ${m26Flag}`).toBe(true);
      expect(tonight?.flags, `missing ${m26Flag} in tonight-showcase`).toContain(m26Flag);
    }
  });

  it('ships 6 curated Experience Bundles (incl. O’Neill Showcase & AI Agent & Multiplayer), synced Wave 600+ catalog descriptions, Copy Flags URL & instant search filtering (#3598, #3924)', () => {
    const registered = allFlags();
    const registeredNames = new Set(registered.map((f) => f.name));
    const liveEntries = buildWebEntries(registered);

    // 6 curated 1-click Experience Bundles appear at the top of WEB_FLAG_HUB_PRESETS.
    expect(EXPERIENCE_BUNDLE_PRESETS.map((p) => p.id)).toEqual([
      'living-world',
      'scenic-flight',
      'oneill-habitat',
      'ai-agents-multiplayer',
      'oneill-showcase',
      'ai-agent-multiplayer',
    ]);
    expect(WEB_FLAG_HUB_PRESETS.slice(0, 6).map((p) => p.id)).toEqual([
      'living-world',
      'scenic-flight',
      'oneill-habitat',
      'ai-agents-multiplayer',
      'oneill-showcase',
      'ai-agent-multiplayer',
    ]);
    for (const bundle of EXPERIENCE_BUNDLE_PRESETS) {
      for (const f of bundle.flags) {
        expect(
          registeredNames.has(f),
          `bundle ${bundle.id} flag ${f} must exist in allFlags()`,
        ).toBe(true);
      }
    }

    // Updated Wave 500–600+ descriptions are surfaced cleanly.
    const byId = new Map(liveEntries.map((e) => [e.id, e]));
    for (const key of [
      'living-explore',
      'soaring-hud',
      'ring-minimap',
      'sound-mixer',
      'audio-compass',
      'shared-directory',
      'photo-studio',
      'habitat-telemetry',
      'expedition-journal',
      'fast-travel',
      'field-guide',
      'flight-autopilot',
      'explorer-avatars',
      'rim-aurora',
      'starwell-beams',
      'arch-sunbeams',
      'landing-beacons',
    ]) {
      expect(byId.get(key)?.description.length, `missing curated desc for ${key}`).toBeGreaterThan(
        20,
      );
    }

    // Controller exposes exact shareable flags URL for 1-click Copy Flags URL.
    const { doc, win } = makeStubDocAndWin('?flags=flag-hub,oneill-cylinder,world-lab');
    const ctrl = attachFlagHub(makeFakeApp([FLAG_HUB_FLAG, 'oneill-cylinder', 'world-lab']), {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      availableFlags: registered.map((f) => ({ name: f.name, task: f.task, turnsOn: f.turnsOn })),
    });
    const shareUrl = ctrl.getActiveFlagsUrl();
    expect(shareUrl).toContain('oneill-cylinder');
    expect(shareUrl).toContain('world-lab');
    ctrl.stop();

    // Pure live search filter matches flag id, label, milestone category & description.
    expect(filterFlagHubEntries(liveEntries, '').length).toBe(liveEntries.length);
    expect(filterFlagHubEntries(liveEntries, 'minimap').some((e) => e.id === 'ring-minimap')).toBe(
      true,
    );
    expect(
      filterFlagHubEntries(liveEntries, 'variometer').some((e) => e.id === 'soaring-hud'),
    ).toBe(true);
    expect(
      filterFlagHubEntries(liveEntries, 'autopilot').some((e) => e.id === 'flight-autopilot'),
    ).toBe(true);
    expect(
      filterFlagHubEntries(liveEntries, 'm2').every((e) =>
        `${e.id} ${e.label} ${e.milestone} ${e.description}`.toLowerCase().includes('m2'),
      ),
    ).toBe(true);
    expect(filterFlagHubEntries(liveEntries, 'zzz-no-such-flag-xyz')).toEqual([]);

    // `#5106` CSS hygiene & forced-colors compliance on search enhancer stylesheet.
    expect(FLAG_HUB_SEARCH_CSS).not.toContain('!important');
    expect(FLAG_HUB_SEARCH_CSS).not.toContain('.aw-ui[hidden]');
    expect(FLAG_HUB_SEARCH_CSS).toContain('@media (forced-colors: active)');
  });

  it('guarantees strictly unique Showcase Bundle titles and curates live Wave 600-700 render spectacles (#4325)', () => {
    const seenIds = new Set<string>();
    const seenLabels = new Set<string>();
    const normalizeTitle = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
    for (const preset of WEB_FLAG_HUB_PRESETS) {
      expect(seenIds.has(preset.id), `duplicate preset id: ${preset.id}`).toBe(false);
      seenIds.add(preset.id);
      const norm = normalizeTitle(preset.label);
      expect(seenLabels.has(norm), `duplicate preset title: ${preset.label}`).toBe(false);
      seenLabels.add(norm);
    }

    // Disambiguated AI & Shared Worlds Experience Bundle titles.
    const partyBundle = EXPERIENCE_BUNDLE_PRESETS.find((p) => p.id === 'ai-agents-multiplayer');
    const mcpLabBundle = EXPERIENCE_BUNDLE_PRESETS.find((p) => p.id === 'ai-agent-multiplayer');
    expect(partyBundle?.label).toBe('Shared Worlds & AI Party');
    expect(mcpLabBundle?.label).toBe('AI Agents & MCP Lab');

    // Verified live Wave 600-700 render spectacles & flight flags are curated and searchable.
    const liveEntries = buildWebEntries(allFlags());
    const byId = new Map(liveEntries.map((e) => [e.id, e]));
    expect(WAVE_600_700_RENDER_SPECTACLE_ENTRIES.length).toBeGreaterThanOrEqual(15);
    for (const id of [
      'arch-earthshine',
      'endcap-veil',
      'green-flash',
      'subsun-glint',
      'glacier-calving',
      'solar-corona',
      'lagoon-manta',
      'ocean-dolphins',
      'canyon-swifts',
      'oneill-mirror-glint',
      'ringworld-flight',
      'warp-streaks',
      'rim-spires',
      'space-tethers',
    ]) {
      const entry = byId.get(id);
      expect(entry, `missing Wave 600-700 catalog entry for ${id}`).toBeDefined();
      expect(entry?.label.trim().length).toBeGreaterThan(3);
      expect(entry?.description.trim().length).toBeGreaterThan(20);
    }
    expect(
      filterFlagHubEntries(liveEntries, 'dolphin').some((e) => e.id === 'ocean-dolphins'),
    ).toBe(true);
    expect(
      filterFlagHubEntries(liveEntries, 'earthshine').some((e) => e.id === 'arch-earthshine'),
    ).toBe(true);
  });

  it('ships 4 curated 1-click M3–M6 Milestone Showcase Bundles referencing only verified live flags', () => {
    const registered = allFlags();
    const registeredNames = new Set(registered.map((f) => f.name));
    const liveEntries = buildWebEntries(registered);
    const entryIds = new Set(liveEntries.map((e) => e.id));

    expect(MILESTONE_SHOWCASE_BUNDLES.map((p) => p.id)).toEqual([
      'm3-living-ring-showcase',
      'm4-shared-transit-showcase',
      'm5-survival-shelter-showcase',
      'm6-beyond-ring-showcase',
    ]);
    expect(WEB_FLAG_HUB_PRESETS.slice(6, 10).map((p) => p.id)).toEqual([
      'm3-living-ring-showcase',
      'm4-shared-transit-showcase',
      'm5-survival-shelter-showcase',
      'm6-beyond-ring-showcase',
    ]);

    for (const bundle of MILESTONE_SHOWCASE_BUNDLES) {
      expect(bundle.flags.length).toBeGreaterThanOrEqual(4);
      expect(bundle.summary.trim().length).toBeGreaterThan(20);
      for (const flagName of bundle.flags) {
        expect(
          registeredNames.has(flagName),
          `milestone bundle ${bundle.id} flag "${flagName}" must be registered in allFlags()`,
        ).toBe(true);
        expect(entryIds.has(flagName)).toBe(true);
      }
      const applied = applyPresetToFlags([FLAG_HUB_FLAG], bundle, {
        keepHubFlag: true,
        catalog: liveEntries,
      });
      expect(matchingPresetId(applied, WEB_FLAG_HUB_PRESETS)).toBe(bundle.id);
    }

    const byId = new Map(MILESTONE_SHOWCASE_BUNDLES.map((b) => [b.id, b]));
    expect(byId.get('m3-living-ring-showcase')?.flags).toEqual([
      'ecology',
      'fauna',
      'migration-flocks',
      'cloud-glories',
      'underground-caves',
      'caves-lighting',
      'starwell-beams',
      'living-explore',
    ]);
    expect(byId.get('m4-shared-transit-showcase')?.flags).toEqual([
      'shared-edits',
      'live-presence',
      'transit',
      'orbital-relays',
      'physical-artifacts',
      'webmcp',
      'agent-explorer',
    ]);
    expect(byId.get('m5-survival-shelter-showcase')?.flags).toEqual([
      'survival',
      'building',
      'digging',
      'gear',
      'audio-director',
    ]);
    expect(byId.get('m6-beyond-ring-showcase')?.flags).toEqual([
      'system-space',
      'builders-gate',
      'rim-launch-plumes',
      'rim-wall-plumes',
      'ringworld-flight',
      'soaring-hud',
      'ring-minimap',
    ]);

    // v3: all 7 newly live M3/M4/M6 render flags are curated under their proper milestones and searchable.
    const entryMap = new Map(liveEntries.map((e) => [e.id, e]));
    for (const [id, milestone] of [
      ['builders-gate', 'm6-beyond-ring'],
      ['rim-launch-plumes', 'm6-beyond-ring'],
      ['rim-wall-plumes', 'm6-beyond-ring'],
      ['orbital-relays', 'm4-transit-lore-building'],
      ['physical-artifacts', 'm4-transit-lore-building'],
      ['migration-flocks', 'm3-living-ring'],
      ['cloud-glories', 'm3-living-ring'],
    ] as const) {
      expect(entryMap.get(id)?.milestone).toBe(milestone);
      expect(entryMap.get(id)?.description.length).toBeGreaterThan(20);
      expect(filterFlagHubEntries(liveEntries, id).some((e) => e.id === id)).toBe(true);
    }

    // v3/v4: 5-selector Clean View + mobile 600px clamp + tool-dock/live-presence max-height yields + forced-colors parity with zero !important.
    expect(FLAG_HUB_SEARCH_CSS).toContain('body.aw-clean dialog.aw-flaghub-dialog');
    expect(FLAG_HUB_SEARCH_CSS).toContain('.aw-ui.aw-clean dialog.aw-flaghub-dialog');
    expect(FLAG_HUB_SEARCH_CSS).toContain('@media (max-width: 600px)');
    expect(FLAG_HUB_SEARCH_CSS).toContain('width: calc(100vw - 24px);');
    expect(FLAG_HUB_SEARCH_CSS).toContain(
      ':where(body:has(.aw-p-tool-dock:not([hidden]))) dialog.aw-flaghub-dialog',
    );
    expect(FLAG_HUB_SEARCH_CSS).toContain(
      ':where(body:has(.aw-live-presence:not([hidden]))) dialog.aw-flaghub-dialog',
    );
    expect(FLAG_HUB_SEARCH_CSS).toContain('forced-color-adjust: auto');
    expect(FLAG_HUB_SEARCH_CSS).toContain(':hover:not(:disabled)');
    expect(FLAG_HUB_SEARCH_CSS).toContain('color: GrayText;');
    expect(FLAG_HUB_SEARCH_CSS).toContain('opacity: 1;');
    expect(FLAG_HUB_SEARCH_CSS).not.toContain('!important');

    // v4: prototype-key safety in ENTRY_DESCRIPTION_OVERRIDES & refreshed 26+ generator catalog copy.
    expect(hasCuratedFlagHubDescription('audio-compass')).toBe(true);
    expect(hasCuratedFlagHubDescription('toString')).toBe(false);
    expect(hasCuratedFlagHubDescription('constructor')).toBe(false);
    expect(hasCuratedFlagHubDescription('__proto__')).toBe(false);
    const protoEntries = buildWebEntries([
      { name: 'toString', task: 't', turnsOn: 'Safe custom flag description' },
      { name: 'constructor', task: 't', turnsOn: 'Safe constructor flag description' },
    ]);
    expect(protoEntries.find((e) => e.id === 'toString')?.description).toBe(
      'Safe custom flag description',
    );
    expect(protoEntries.find((e) => e.id === 'constructor')?.description).toBe(
      'Safe constructor flag description',
    );
    expect(entryMap.get('world-lab')?.description).toContain('26+');
    expect(entryMap.get('audio-compass')?.description).toContain('26+');
  });
});
