// Unit tests for /w/ shared-worlds umbrella flag (#5907, Gap G4):
// Verifies that /w/<ring> enables shared-world-sync, shared-edits, explorer-avatars, and
// shared-directory without ?flags=, while / and /r/ stay completely silent and ?flags=no-shared-worlds
// disables all four on /w/.
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, AppRingUpdate } from '../app.ts';
import * as avatarsBoot from '../avatars/boot.ts';
import * as playerReportsBoot from '../player-reports/boot.ts';
import * as sharedDirectoryBoot from '../shared-directory/boot.ts';
import * as sharedEditsBoot from '../shared-edits/boot.ts';
import * as sharedWorldBoot from '../shared-world/boot.ts';
import { SHARED_WORLDS_UMBRELLA } from '../skeleton/default-flags.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { EXPLORER_AVATARS_FLAG } from './explorer-avatars.ts';
import { SHARED_DIRECTORY_FLAG } from './shared-directory.ts';
import { SHARED_EDITS_FLAG } from './shared-edits.ts';
import { SHARED_WORLD_SYNC_FLAG } from './shared-world-sync.ts';
import sharedWorldsFlag, {
  SHARED_WORLDS_CHILD_FLAGS,
  SHARED_WORLDS_FLAG,
} from './shared-worlds.ts';

afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function stubWindowLocation(pathname: string, search = '') {
  let curPathname = pathname;
  let curSearch = search;
  const winBus = new EventTarget();
  const docBus = new EventTarget();
  const doc = {
    body: { appendChild: vi.fn() },
    head: { appendChild: vi.fn(), querySelector: () => null },
    documentElement: { classList: { contains: () => false } },
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({ style: {}, setAttribute: () => {}, addEventListener: () => {} }),
    addEventListener: docBus.addEventListener.bind(docBus),
    removeEventListener: docBus.removeEventListener.bind(docBus),
    dispatchEvent: docBus.dispatchEvent.bind(docBus),
  };
  const win = {
    location: {
      get pathname() {
        return curPathname;
      },
      get search() {
        return curSearch;
      },
      origin: 'https://arcward.app',
      hash: '',
    },
    addEventListener: winBus.addEventListener.bind(winBus),
    removeEventListener: winBus.removeEventListener.bind(winBus),
    dispatchEvent: winBus.dispatchEvent.bind(winBus),
  };
  vi.stubGlobal('window', win);
  vi.stubGlobal('location', win.location);
  vi.stubGlobal('document', doc);
  return {
    setLocation(nextPathname: string, nextSearch = '') {
      curPathname = nextPathname;
      curSearch = nextSearch;
    },
  };
}

function createFakeApp(opts: { shared?: boolean; flags?: readonly string[] } = {}) {
  const { spec } = ringSpecFromName('amber-hollow');
  const ringListeners = new Set<(u: AppRingUpdate) => void>();
  const addressFlags = [...(opts.flags ?? [])];
  const app = {
    flags: [...addressFlags],
    address: {
      ring: 'amber-hollow',
      overrides: {},
      flags: addressFlags,
      ...(opts.shared ? { shared: true } : {}),
    },
    spec,
    started: Promise.resolve(true),
    readLiveView: () => ({ pos: { ts0: 0, s: 0, u: 0, h: 20 }, look: [0, 0] as const }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 0, u: 0, h: 20 },
      look: [0, 0] as const,
      timeS: 1000,
    }),
    onRingChange: (fn: (u: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
    sim: { on: () => () => {}, send: vi.fn() },
    render: { on: () => () => {}, send: vi.fn() },
  } as unknown as App;

  return {
    app,
    emitRingChange(shared = false) {
      for (const fn of ringListeners) {
        fn({
          spec,
          address: {
            ring: 'amber-hollow',
            overrides: {},
            flags: addressFlags,
            ...(shared ? { shared: true } : {}),
          },
          spawn: { ts0: 0, s: 0, u: 0, h: 20 },
          look: [0, 0],
          timeS: 1000,
          mode: 'walk',
          fromClass: spec.ringClass,
          toClass: spec.ringClass,
          keepView: false,
        });
      }
    },
  };
}

function spyAllSharedBootModules() {
  const stopSync = vi.fn();
  const stopEdits = vi.fn();
  const stopAvatars = vi.fn();
  const stopDir = vi.fn();
  const stopReports = vi.fn();

  const syncSpy = vi.spyOn(sharedWorldBoot, 'attachSharedWorldSync').mockReturnValue({
    client: {} as sharedWorldBoot.SharedWorldSyncController['client'],
    status: () => ({}) as ReturnType<sharedWorldBoot.SharedWorldSyncController['status']>,
    habitat: () => ({}) as ReturnType<sharedWorldBoot.SharedWorldSyncController['habitat']>,
    telemetry: () => ({}) as ReturnType<sharedWorldBoot.SharedWorldSyncController['telemetry']>,
    refreshPosition: () => null,
    setHideAgents: () => {},
    syncNow: async () => ({ sent: 0, applied: 0 }),
    stop: stopSync,
  });

  const editsSpy = vi.spyOn(sharedEditsBoot, 'attachSharedEdits').mockReturnValue({
    client: { flushQueue: vi.fn() } as unknown as sharedEditsBoot.SharedEditsController['client'],
    open: false,
    setOpen: vi.fn(),
    toggleOpen: vi.fn(() => true),
    getFilter: () => 'all',
    setFilter: () => {},
    getCategoryFilter: () => 'all',
    setCategoryFilter: () => {},
    getSearchQuery: () => '',
    setSearchQuery: () => {},
    getSummaryText: () => '',
    copySummary: async () => false,
    getSyncFeedback: () => null,
    submitEdit: vi.fn(() => ({ ok: true as const, entry: {} as never, queuedForNetwork: false })),
    status: () => ({}) as ReturnType<sharedEditsBoot.SharedEditsController['status']>,
    stop: stopEdits,
  });

  const avatarsSpy = vi.spyOn(avatarsBoot, 'attachExplorerAvatars').mockReturnValue({
    visible: true,
    hideAgents: false,
    trackedCount: 0,
    setVisible: vi.fn(),
    setHideAgents: vi.fn(),
    ingest: vi.fn(),
    flush: vi.fn(),
    clear: vi.fn(),
    stop: stopAvatars,
  });

  const dirSpy = vi.spyOn(sharedDirectoryBoot, 'attachSharedDirectory').mockReturnValue({
    open: false,
    isSharedWorld: true,
    loadState: 'idle',
    entries: [],
    filteredEntries: [],
    filter: 'all',
    searchQuery: '',
    lastError: null,
    setOpen: vi.fn(),
    setFilter: vi.fn(),
    setSearchQuery: vi.fn(),
    copyMcpJoinCommand: async () => false,
    refresh: async () => {},
    stop: stopDir,
  });

  const reportsSpy = vi.spyOn(playerReportsBoot, 'attachPlayerReports').mockReturnValue({
    panel: null,
    stop: stopReports,
  });

  return {
    syncSpy,
    editsSpy,
    avatarsSpy,
    dirSpy,
    reportsSpy,
    stopSync,
    stopEdits,
    stopAvatars,
    stopDir,
    stopReports,
  };
}

describe('shared-worlds umbrella flag (#5907)', () => {
  it('registers shared-worlds in allFlags(), keeps child flags out of SKELETON_DEFAULT_FLAGS, and honors no-shared-worlds', () => {
    expect(SHARED_WORLDS_FLAG).toBe('shared-worlds');
    expect(SHARED_WORLDS_FLAG).toBe(SHARED_WORLDS_UMBRELLA);
    expect(SHARED_WORLDS_CHILD_FLAGS).toEqual([
      SHARED_WORLD_SYNC_FLAG,
      SHARED_EDITS_FLAG,
      EXPLORER_AVATARS_FLAG,
      SHARED_DIRECTORY_FLAG,
    ]);
    expect(sharedWorldsFlag.stage).toBe('core');
    expect(sharedWorldsFlag.defaultEnabled).toBe(true);

    const registered = allFlags();
    const byName = new Map(registered.map((f) => [f.name, f]));
    expect(byName.get('shared-worlds')).toBeDefined();
    for (const child of SHARED_WORLDS_CHILD_FLAGS) {
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(child);
    }

    const defaultActive = new Set(flagsOn([], registered).map((f) => f.name));
    expect(defaultActive.has('shared-worlds')).toBe(true);
    for (const child of SHARED_WORLDS_CHILD_FLAGS) {
      expect(defaultActive.has(child)).toBe(false);
    }

    for (const optOut of ['no-shared-worlds', '-shared-worlds']) {
      const active = new Set(flagsOn([optOut], registered).map((f) => f.name));
      expect(active.has('shared-worlds')).toBe(false);
    }
  });

  it.each(['/', '/ring-world/'])(
    'on %sw/<ring> turns on all 4 shared flags without ?flags=, wires explorer-avatars render port, and tears down cleanly',
    async (base) => {
      vi.stubEnv('BASE_URL', base);
      const pathname = `${base}w/amber-hollow`;
      stubWindowLocation(pathname, '');
      const spies = spyAllSharedBootModules();

      const posted: Array<{ kind: string; msg: unknown }> = [];
      const bootOpts = {
        location: { pathname, search: '', hash: '' },
        workerFlags: ['render-terrain'],
        workers: (kind: 'render' | 'sim' | 'worldgen') =>
          ({
            postMessage: (msg: unknown) => posted.push({ kind, msg }),
          }) as unknown as Worker,
      } as unknown as AppOptions;

      const stopCfg = sharedWorldsFlag.configure?.(bootOpts);
      expect(bootOpts.workerFlags).toContain('shared-world-sync');
      expect(bootOpts.workerFlags).toContain('shared-edits');
      expect(bootOpts.workerFlags).toContain('explorer-avatars');
      expect(bootOpts.workerFlags).toContain('shared-directory');

      bootOpts.workers?.('render', 0);
      expect(
        posted.some(
          (p) =>
            p.kind === 'render' &&
            Boolean(
              (p.msg as { __arcwardExplorerAvatarsPort?: boolean }).__arcwardExplorerAvatarsPort,
            ),
        ),
      ).toBe(true);

      const { app } = createFakeApp({ shared: true });
      const stopApply = sharedWorldsFlag.apply?.(app);
      await vi.dynamicImportSettled();

      expect(spies.syncSpy).toHaveBeenCalledTimes(1);
      expect(spies.editsSpy).toHaveBeenCalledTimes(1);
      expect(spies.editsSpy.mock.calls[0]?.[1]).toEqual({ mountTrigger: true });
      expect(spies.avatarsSpy).toHaveBeenCalledTimes(1);
      expect(spies.avatarsSpy.mock.calls[0]?.[1]?.renderPort).toBeDefined();
      expect(spies.dirSpy).toHaveBeenCalledTimes(1);
      expect(spies.reportsSpy).toHaveBeenCalledTimes(1);

      stopApply?.();
      stopCfg?.();
      expect(spies.stopSync).toHaveBeenCalledTimes(1);
      expect(spies.stopEdits).toHaveBeenCalledTimes(1);
      expect(spies.stopAvatars).toHaveBeenCalledTimes(1);
      expect(spies.stopDir).toHaveBeenCalledTimes(1);
      expect(spies.stopReports).toHaveBeenCalledTimes(1);
    },
  );

  it('on / and /r/<ring> loads none of the 4 shared flags, makes zero /_/w/ requests, and activates only if /w/ opens', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('unexpected network fetch on /r/')));
    vi.stubGlobal('fetch', fetchSpy);
    const loc = stubWindowLocation('/r/amber-hollow', '');
    const spies = spyAllSharedBootModules();

    for (const pathname of ['/', '/r/amber-hollow']) {
      loc.setLocation(pathname, '');
      const posted: unknown[] = [];
      const bootOpts = {
        location: { pathname, search: '', hash: '' },
        workerFlags: ['render-terrain'],
        workers: () => ({ postMessage: (m: unknown) => posted.push(m) }) as unknown as Worker,
      } as unknown as AppOptions;

      expect(sharedWorldsFlag.configure?.(bootOpts)).toBeUndefined();
      expect(bootOpts.workerFlags).toEqual(['render-terrain']);
      bootOpts.workers?.('render', 0);
      expect(posted).toHaveLength(0);
    }

    const { app, emitRingChange } = createFakeApp({ shared: false });
    const stop = sharedWorldsFlag.apply?.(app);
    await vi.dynamicImportSettled();

    expect(spies.syncSpy).not.toHaveBeenCalled();
    expect(spies.editsSpy).not.toHaveBeenCalled();
    expect(spies.avatarsSpy).not.toHaveBeenCalled();
    expect(spies.dirSpy).not.toHaveBeenCalled();
    expect(spies.reportsSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Another /r/ -> /r/ transition remains 100% quiet.
    emitRingChange(false);
    await vi.dynamicImportSettled();
    expect(spies.syncSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Navigating to /w/ activates all 4 shared modules.
    loc.setLocation('/w/amber-hollow', '');
    emitRingChange(true);
    await vi.dynamicImportSettled();
    expect(spies.syncSpy).toHaveBeenCalledTimes(1);
    expect(spies.editsSpy).toHaveBeenCalledTimes(1);
    expect(spies.avatarsSpy).toHaveBeenCalledTimes(1);
    expect(spies.dirSpy).toHaveBeenCalledTimes(1);

    stop?.();
  });

  it('?flags=no-shared-worlds disables all 4 shared flags on /w/ and honors individual child opt-outs', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('unexpected /_/w/ fetch')));
    vi.stubGlobal('fetch', fetchSpy);
    const loc = stubWindowLocation('/w/amber-hollow', '?flags=no-shared-worlds');
    const spies = spyAllSharedBootModules();

    const bootOptsNo = {
      location: { pathname: '/w/amber-hollow', search: '?flags=no-shared-worlds', hash: '' },
      workerFlags: ['render-terrain'],
    } as unknown as AppOptions;
    expect(sharedWorldsFlag.configure?.(bootOptsNo)).toBeUndefined();
    expect(bootOptsNo.workerFlags).toEqual(['render-terrain']);

    const { app: appNo } = createFakeApp({ shared: true, flags: ['no-shared-worlds'] });
    const stopNo = sharedWorldsFlag.apply?.(appNo);
    await vi.dynamicImportSettled();
    expect(spies.syncSpy).not.toHaveBeenCalled();
    expect(spies.editsSpy).not.toHaveBeenCalled();
    expect(spies.avatarsSpy).not.toHaveBeenCalled();
    expect(spies.dirSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    stopNo?.();

    // Individual opt-out (?flags=no-shared-edits) disables only shared-edits while enabling the other 3.
    loc.setLocation('/w/amber-hollow', '?flags=no-shared-edits');
    const bootOptsPartial = {
      location: { pathname: '/w/amber-hollow', search: '?flags=no-shared-edits', hash: '' },
      workerFlags: ['render-terrain'],
    } as unknown as AppOptions;
    const stopCfgPartial = sharedWorldsFlag.configure?.(bootOptsPartial);
    expect(bootOptsPartial.workerFlags).toContain('shared-world-sync');
    expect(bootOptsPartial.workerFlags).toContain('explorer-avatars');
    expect(bootOptsPartial.workerFlags).toContain('shared-directory');
    expect(bootOptsPartial.workerFlags).not.toContain('shared-edits');

    const { app: appPartial } = createFakeApp({ shared: true, flags: ['no-shared-edits'] });
    const stopPartial = sharedWorldsFlag.apply?.(appPartial);
    await vi.dynamicImportSettled();
    expect(spies.syncSpy).toHaveBeenCalledTimes(1);
    expect(spies.avatarsSpy).toHaveBeenCalledTimes(1);
    expect(spies.dirSpy).toHaveBeenCalledTimes(1);
    expect(spies.editsSpy).not.toHaveBeenCalled();
    expect(spies.reportsSpy).not.toHaveBeenCalled();
    stopPartial?.();
    stopCfgPartial?.();
  });

  it('avoids duplicate explorer-avatars port/controller when ?flags=explorer-avatars is also explicit on /w/', async () => {
    stubWindowLocation('/w/amber-hollow', '?flags=explorer-avatars');
    const spies = spyAllSharedBootModules();

    const bootOpts = {
      location: { pathname: '/w/amber-hollow', search: '?flags=explorer-avatars', hash: '' },
      workerFlags: ['explorer-avatars'],
    } as unknown as AppOptions;
    const stopCfg = sharedWorldsFlag.configure?.(bootOpts);
    expect(stopCfg).toBeUndefined();

    const { app } = createFakeApp({ shared: true, flags: ['explorer-avatars'] });
    const stopApply = sharedWorldsFlag.apply?.(app);
    await vi.dynamicImportSettled();

    // explorer-avatars is already explicitly handled by flagsOn; shared-worlds enables the other 3.
    expect(spies.avatarsSpy).not.toHaveBeenCalled();
    expect(spies.syncSpy).toHaveBeenCalledTimes(1);
    expect(spies.editsSpy).toHaveBeenCalledTimes(1);
    expect(spies.dirSpy).toHaveBeenCalledTimes(1);
    stopApply?.();
  });
});
