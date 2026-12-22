// Unit tests for /w/ shared-worlds umbrella flag (#5907, Gap G4):
// Verifies that /w/<ring> enables shared-world-sync, shared-edits, explorer-avatars, and
// shared-directory without ?flags=, while / and /r/ stay completely silent and ?flags=no-shared-worlds
// disables all four on /w/.
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, AppRingUpdate } from '../app.ts';
import { readAddress } from '../app.ts';
import * as avatarsBoot from '../avatars/boot.ts';
import { stripBase } from '../base-path.ts';
import { detectSharedEchoWorld } from '../echo-stones/remote.ts';
import * as playerReportsBoot from '../player-reports/boot.ts';
import { ringKeyFromPathname } from '../player-reports/model.ts';
import { buildLiveLocationLink } from '../share/actions.ts';
import * as sharedDirectoryBoot from '../shared-directory/boot.ts';
import { buildJoinSharedWorldUrl, isSharedWorldPath } from '../shared-directory/model.ts';
import * as sharedEditsBoot from '../shared-edits/boot.ts';
import { isSharedWorldPathname as isEditsSharedPathname } from '../shared-edits/types.ts';
import * as sharedWorldBoot from '../shared-world/boot.ts';
import { isSharedWorldPathname as isSyncSharedPathname } from '../shared-world/types.ts';
import { detectSharedSignalFiresWorld } from '../signal-fires/remote.ts';
import { SHARED_WORLDS_UMBRELLA } from '../skeleton/default-flags.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { EXPLORER_AVATARS_FLAG } from './explorer-avatars.ts';
import { SHARED_DIRECTORY_FLAG } from './shared-directory.ts';
import sharedEditsFlag, { SHARED_EDITS_FLAG } from './shared-edits.ts';
import { SHARED_WORLD_SYNC_FLAG } from './shared-world-sync.ts';
import sharedWorldsFlag, {
  SHARED_WORLDS_CHILD_FLAGS,
  SHARED_WORLDS_FLAG,
} from './shared-worlds.ts';

afterEach(async () => {
  await vi.dynamicImportSettled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

  it('on /w/<ring> turns on all 4 shared flags without ?flags=, wires explorer-avatars render port, and tears down cleanly', async () => {
    stubWindowLocation('/w/amber-hollow', '');
    const spies = spyAllSharedBootModules();

    const posted: Array<{ kind: string; msg: unknown }> = [];
    const bootOpts = {
      location: { pathname: '/w/amber-hollow', search: '', hash: '' },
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
  });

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

  it('activates all 4 shared features for generated /ring-world/w/<ring> live links while honoring solo, opt-outs, coordinates, similar prefixes, and root deployments (#6210)', async () => {
    vi.stubEnv('BASE_URL', '/ring-world/');

    const { url, path, liveAddress } = buildLiveLocationLink('https://paulkinlan.github.io', {
      ring: 'amber-hollow',
      sector: 'tavu-mirel',
      x: 4821.3,
      y: -112.8,
      look: [120, -15],
      t: 0.42,
      overrides: {},
      flags: ['class-atmosphere'],
    });
    expect(url).toMatch(
      /^https:\/\/paulkinlan\.github\.io\/ring-world\/w\/amber-hollow\/tavu-mirel\/4821\.3,-112\.8\?/,
    );
    const generated = new URL(url);
    expect(generated.pathname).toBe('/ring-world/w/amber-hollow/tavu-mirel/4821.3,-112.8');
    expect(liveAddress.shared).toBe(true);
    expect(buildJoinSharedWorldUrl('Crimson Bay')).toBe(
      '/ring-world/w/crimson-bay?flags=live-presence,explorer-avatars,shared-edits',
    );

    // Cold address parsing preserves shared mode and coordinates under `/ring-world/`.
    const coldAddr = readAddress(stripBase(generated.pathname), generated.search, () => 0.5);
    expect(coldAddr.error).toBeUndefined();
    expect(coldAddr.address.shared).toBe(true);
    expect(coldAddr.address.sector).toBe('tavu-mirel');
    expect(coldAddr.address.x).toBe(4821.3);
    expect(coldAddr.address.y).toBe(-112.8);

    // Sub-path clients recognize `/ring-world/w/...`.
    expect(isSharedWorldPath(generated.pathname)).toBe(true);
    expect(isSyncSharedPathname(generated.pathname)).toBe(true);
    expect(isEditsSharedPathname(generated.pathname)).toBe(true);
    expect(detectSharedEchoWorld(null, generated.pathname)).toBe(true);
    expect(detectSharedSignalFiresWorld(null, generated.pathname)).toBe(true);
    expect(ringKeyFromPathname(generated.pathname)).toBe('amber-hollow');

    // Similar prefixes and solo routes stay solo/false under `/ring-world/`.
    for (const nonShared of [
      '/ring-world/',
      '/ring-world/r/amber-hollow',
      '/ring-world/r/amber-hollow/tavu-mirel/4821.3,-112.8',
      '/ring-world/w-foo',
      '/ring-world-2/w/amber-hollow',
      '/ring-worldly/w/amber-hollow',
      '/other/w/amber-hollow',
    ]) {
      expect(isSharedWorldPath(nonShared), nonShared).toBe(false);
      expect(isSyncSharedPathname(nonShared), nonShared).toBe(false);
      expect(isEditsSharedPathname(nonShared), nonShared).toBe(false);
      expect(detectSharedEchoWorld(null, nonShared), nonShared).toBe(false);
      expect(detectSharedSignalFiresWorld(null, nonShared), nonShared).toBe(false);
      expect(ringKeyFromPathname(nonShared), nonShared).toBeNull();
    }

    // Cold boot on the copied `/ring-world/w/<ring>/...` live link activates all 4 shared features.
    const loc = stubWindowLocation(generated.pathname, generated.search);
    const spies = spyAllSharedBootModules();
    const sentToRender: unknown[] = [];
    const baseWorkers = ((kind: 'render' | 'sim' | 'worldgen') => ({
      postMessage: (msg: unknown) => {
        if (kind === 'render') sentToRender.push(msg);
      },
    })) as unknown as NonNullable<AppOptions['workers']>;

    const bootOpts = {
      location: { pathname: generated.pathname, search: generated.search, hash: '' },
      workerFlags: ['render-terrain'],
      workers: baseWorkers,
    } as unknown as AppOptions;
    const stopCfg = sharedWorldsFlag.configure?.(bootOpts);
    expect(bootOpts.workerFlags).toEqual(
      expect.arrayContaining(SHARED_WORLDS_CHILD_FLAGS as unknown as string[]),
    );
    const { app } = createFakeApp({ shared: true, flags: liveAddress.flags });
    const stopApply = sharedWorldsFlag.apply?.(app);
    const stopExplicitEdits = sharedEditsFlag.apply?.(app);
    await vi.dynamicImportSettled();
    bootOpts.workers?.('render', 0);

    expect(spies.syncSpy).toHaveBeenCalledTimes(1);
    expect(spies.editsSpy).toHaveBeenCalledTimes(1);
    expect(spies.avatarsSpy).toHaveBeenCalledTimes(1);
    expect(spies.dirSpy).toHaveBeenCalledTimes(1);
    expect(spies.reportsSpy).toHaveBeenCalledTimes(1);
    expect(
      sentToRender.some((m) =>
        Boolean(m && typeof m === 'object' && '__arcwardExplorerAvatarsPort' in m),
      ),
    ).toBe(true);
    stopExplicitEdits?.();
    stopApply?.();
    stopCfg?.();

    // Plain `/ring-world/w/<ring>` with no `?flags=` activates all 4 children from `shared-worlds` alone.
    loc.setLocation(generated.pathname, '');
    const plainBootOpts = {
      location: { pathname: generated.pathname, search: '', hash: '' },
      workerFlags: [],
      workers: baseWorkers,
    } as unknown as AppOptions;
    const stopPlainCfg = sharedWorldsFlag.configure?.(plainBootOpts);
    expect(plainBootOpts.workerFlags).toEqual(
      expect.arrayContaining(SHARED_WORLDS_CHILD_FLAGS as unknown as string[]),
    );
    const { app: plainApp } = createFakeApp({ shared: true, flags: [] });
    const stopPlainApply = sharedWorldsFlag.apply?.(plainApp);
    await vi.dynamicImportSettled();
    expect(spies.syncSpy).toHaveBeenCalledTimes(2);
    expect(spies.editsSpy).toHaveBeenCalledTimes(2);
    expect(spies.avatarsSpy).toHaveBeenCalledTimes(2);
    expect(spies.dirSpy).toHaveBeenCalledTimes(2);
    expect(spies.reportsSpy).toHaveBeenCalledTimes(2);
    stopPlainApply?.();
    stopPlainCfg?.();

    // Opt-outs (`?flags=no-shared-worlds`) suppress all four features on `/ring-world/w/...`.
    loc.setLocation(path.split('?', 1)[0] ?? generated.pathname, '?flags=no-shared-worlds');
    const optOutOpts = {
      location: {
        pathname: generated.pathname,
        search: '?flags=no-shared-worlds',
        hash: '',
      },
      workerFlags: ['render-terrain'],
    } as unknown as AppOptions;
    expect(sharedWorldsFlag.configure?.(optOutOpts)).toBeUndefined();
    expect(optOutOpts.workerFlags).toEqual(['render-terrain']);

    // Solo `/ring-world/r/...` & similar prefix `/ring-world-2/w/...` stay completely silent.
    for (const p of ['/ring-world/r/amber-hollow', '/ring-world-2/w/amber-hollow']) {
      loc.setLocation(p, '');
      const opts = {
        location: { pathname: p, search: '', hash: '' },
        workerFlags: [],
      } as unknown as AppOptions;
      expect(sharedWorldsFlag.configure?.(opts), p).toBeUndefined();
      expect(opts.workerFlags, p).toEqual([]);
    }

    // Root `/` deployment keeps working and rejects `/ring-world/w/...`.
    vi.stubEnv('BASE_URL', '/');
    expect(
      buildLiveLocationLink('https://arcward.app', {
        ring: 'amber-hollow',
        overrides: {},
        flags: [],
      }).path,
    ).toBe('/w/amber-hollow?flags=live-presence,shared-edits');
    expect(isSharedWorldPath('/w/amber-hollow')).toBe(true);
    expect(isSharedWorldPath('/ring-world/w/amber-hollow')).toBe(false);
  });
});

describe('one sky in a shared world (design 79)', () => {
  const realTimeAt = (pathname: string, search = ''): boolean => {
    const opts = { location: { pathname, search } } as unknown as AppOptions;
    sharedWorldsFlag.configure?.(opts);
    return opts.ringRealTime === true;
  };

  it('keeps ring time on /w/ only, and not when shared worlds are off', () => {
    expect(realTimeAt('/w/amber-hollow')).toBe(true);
    expect(realTimeAt('/w/amber-hollow', '?t=0.4')).toBe(true);
    expect(realTimeAt('/r/amber-hollow')).toBe(false);
    expect(realTimeAt('/')).toBe(false);
    expect(realTimeAt('/w/amber-hollow', '?flags=no-shared-worlds')).toBe(false);
  });
});
