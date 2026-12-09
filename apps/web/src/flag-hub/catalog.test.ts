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
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import flagHubFlag, { FLAG_HUB_FLAG } from '../flags/flag-hub.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachFlagHub } from './boot.ts';
import {
  buildWebEntries,
  WEB_FLAG_HUB_CONTROLS,
  WEB_FLAG_HUB_ENTRIES,
  WEB_FLAG_HUB_PRESETS,
} from './presets.ts';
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
    for (let i = 0; i < 20; i++) {
      const candidate = [...emitted].reverse().find((e) => e.type === FLAG_HUB_EVENT)?.detail as
        | FlagHubDetail
        | undefined;
      if (candidate?.availableFlags && candidate.availableFlags.length === registered.length) {
        latestDetail = candidate;
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }

    expect(latestDetail).toBeDefined();
    const items = latestDetail?.availableFlags ?? [];
    expect(items.length).toBe(registered.length);

    const itemByName = new Map(items.map((item) => [item.name, item]));
    expect(itemByName.size).toBe(registered.length);

    for (const reg of registered) {
      const surfaced = itemByName.get(reg.name);
      expect(surfaced).toBeDefined();
      expect(surfaced?.task).toBe(reg.task);
      expect(surfaced?.turnsOn).toBe(reg.turnsOn);
      expect(surfaced?.turnsOn.trim().length).toBeGreaterThan(0);
      expect(surfaced?.active).toBe(reg.name === FLAG_HUB_FLAG || reg.name === 'fauna');
    }

    ctrl.stop();
  });

  it('keeps flag-hub strictly off bare `/` defaults for zero default overhead', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(FLAG_HUB_FLAG);

    const bareRequested = parseFlags('');
    const resolved = resolveSkeletonDefaultFlags(bareRequested);
    expect(resolved).not.toContain(FLAG_HUB_FLAG);

    const active = flagsOn(resolved, allFlags());
    expect(active.some((f) => f.name === FLAG_HUB_FLAG)).toBe(false);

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
    const registeredNames = new Set(allFlags().map((f) => f.name));
    const entryById = new Map(WEB_FLAG_HUB_ENTRIES.map((e) => [e.id, e]));
    const controlFlags = new Set(WEB_FLAG_HUB_CONTROLS.map((c) => c.flag).filter(Boolean));

    // Every registered web flag has an explicit curated Flag Hub entry.
    for (const name of registeredNames) {
      const entry = entryById.get(name);
      expect(entry, `missing WEB_FLAG_HUB_ENTRIES for ${name}`).toBeDefined();
      expect(entry?.description.trim().length).toBeGreaterThan(0);
    }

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
        catalog: WEB_FLAG_HUB_ENTRIES,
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

  it('auto-synthesizes Flag Hub entries for newly discovered flags without requiring central registry edits', () => {
    const entries = buildWebEntries([
      { name: 'thermal-plumes', turnsOn: 'WebGPU spiral thermal updraft columns & HUD' },
      { name: 'rim-aurora', turnsOn: 'WebGPU magnetosphere rimwall aurora curtains & HUD' },
      { name: 'arch-sunbeams', turnsOn: '  ' },
      { name: 'sky-patrol', turnsOn: 'Soaring thermal fauna sky patrol' },
      // Curated flag and duplicate/malformed entries must never overwrite or throw.
      { name: 'digging', turnsOn: 'Should not override curated digging entry' },
      { name: 'sky-patrol', turnsOn: 'Duplicate should be ignored' },
      { name: '   ', turnsOn: 'Blank name ignored' },
      null as unknown as { name: string; turnsOn: string },
    ]);

    const byId = new Map(entries.map((e) => [e.id, e]));
    expect(byId.get('thermal-plumes')).toEqual({
      id: 'thermal-plumes',
      label: 'Thermal Plumes',
      milestone: 'other',
      description: 'WebGPU spiral thermal updraft columns & HUD',
    });
    expect(byId.get('rim-aurora')).toEqual({
      id: 'rim-aurora',
      label: 'Rim Aurora',
      milestone: 'other',
      description: 'WebGPU magnetosphere rimwall aurora curtains & HUD',
    });
    expect(byId.get('arch-sunbeams')).toEqual({
      id: 'arch-sunbeams',
      label: 'Arch Sunbeams',
      milestone: 'other',
      description: 'Experimental feature flag (arch-sunbeams).',
    });
    expect(byId.get('sky-patrol')).toEqual({
      id: 'sky-patrol',
      label: 'Sky Patrol',
      milestone: 'other',
      description: 'Soaring thermal fauna sky patrol',
    });

    // Curated entry override remains untouched.
    expect(byId.get('digging')?.description).toContain('Q carve/apply');

    // Newly synthesized entries are appended deterministically in sorted id order.
    const synthesizedIds = entries
      .filter((e) => ['arch-sunbeams', 'rim-aurora', 'sky-patrol', 'thermal-plumes'].includes(e.id))
      .map((e) => e.id);
    expect(synthesizedIds).toEqual(['arch-sunbeams', 'rim-aurora', 'sky-patrol', 'thermal-plumes']);
  });
});
