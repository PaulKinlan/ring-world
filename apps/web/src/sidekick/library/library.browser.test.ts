import { presets, ringSpecFromName } from '@arcward/ringspec';
import { expect, it, vi } from 'vitest';
import type { App } from '../../app.ts';
import sidekick, { type ActiveSidekick, subscribeSidekick } from '../../flags/sidekick.ts';
import { createSaveRegistry, defineStorageSave } from '../../save-registry/index.ts';
import { mountBlueprintLibrary } from './index.ts';

const LIBRARY_KEY = 'arcward.blueprints.v1';
function libraryRegistry(kind: 'device' | 'progress' = 'device') {
  const registry = createSaveRegistry();
  registry.registerSave(
    defineStorageSave({
      name: 'blueprints',
      version: 1,
      kind,
      owner: 'apps/web/src/sidekick/library',
      holds: 'Private blueprints',
      holdsText: true,
      locations: [{ area: 'local', name: LIBRARY_KEY }],
    }),
  );
  return registry;
}

const part = { kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 0 } as const;
const tower = { v: 1, footprintM: [2, 2], parts: [part], tags: ['not mine'] } as const;

function setup() {
  const host = document.createElement('div');
  const storage = {
    getItem: vi.fn((): string | null => null),
    setItem: vi.fn((_key: string, data: string) => {
      storage.getItem.mockReturnValue(data);
    }),
  };
  const place = vi.fn(() => true);
  const lastJob = vi.fn((): unknown => tower);
  const mount = (
    ownerId = 'me',
    flags = ['sidekick', 'sidekick-build'],
    registry = libraryRegistry(),
  ) => mountBlueprintLibrary(host, { flags, ownerId, storage, registry, lastJob, place });
  function input(type: string, value: string) {
    const field = host.querySelector<HTMLInputElement>(`input[type=${type}]`);
    if (!field) throw new Error(`Missing ${type} field`);
    field.value = value;
    field.dispatchEvent(new Event('input'));
  }
  const save = () => host.querySelector('button')?.click();
  return { host, storage, place, lastJob, mount, input, save };
}

it('restores private builds for the active controller across solo boots', async () => {
  const { mount, host, save } = setup();
  const { spec } = ringSpecFromName('delvor-furraszen', presets.small);
  const ownerId = `p_${'b'.repeat(32)}`;
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({ ownerId }));
  try {
    for (const reload of [false, true]) {
      const app = {
        flags: ['sidekick', 'sidekick-build'],
        address: { shared: false },
        spec,
      } as unknown as App;
      const ready = new Promise<ActiveSidekick>((resolve) => {
        subscribeSidekick(app, (session) => {
          if (session) resolve(session);
        });
      });
      const stop = sidekick.apply?.(app);
      try {
        const { controller } = await ready;
        expect(controller.ownerId).toBe(ownerId);
        expect(controller.sidekick).toBe(`${ownerId}:1`);
        const unmount = mount(controller.ownerId ?? '');
        if (!reload) save();
        expect(host.querySelectorAll('li')).toHaveLength(1);
        unmount();
      } finally {
        stop?.();
      }
    }
  } finally {
    fetch.mockRestore();
  }
});

it('keeps the library out of world exports', () => {
  const registry = libraryRegistry();
  const { mount, storage, save } = setup();
  mount('me', undefined, registry);
  save();
  expect(storage.setItem).toHaveBeenCalledWith(LIBRARY_KEY, expect.any(String));
  const owner = registry.ownerOf('local', LIBRARY_KEY);
  expect(owner).toBeDefined();
  expect(registry.listSaves({ exportedOnly: true })).not.toContain(owner);
});

it('never opens an unregistered or world-exported store', () => {
  const { mount, storage, host } = setup();
  mount('me', undefined, createSaveRegistry());
  mount('me', undefined, libraryRegistry('progress'));
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(host.childElementCount).toBe(0);
});

it('does not touch storage or UI without both flags', () => {
  const { host, storage, mount } = setup();
  mount('me', ['sidekick']);
  mount('me', ['sidekick-build']);
  expect(host.childElementCount).toBe(0);
  expect(storage.getItem).not.toHaveBeenCalled();
});

it('reloads only my builds, filters by tags and count, places without tags or a brain', () => {
  const { mount, host, lastJob, place, input, save } = setup();
  const stop = mount();
  input('text', ' North, <img> ');
  save();
  const canopy = { ...part, kind: 'canopy', h: 1 };
  lastJob.mockReturnValue({ ...tower, parts: [part, canopy] });
  input('text', 'North, high');
  save();
  stop();
  expect(host.childElementCount).toBe(0);
  const other = mount('someone else');
  expect(host.querySelector('li')).toBeNull();
  other();
  mount();
  expect(host.querySelectorAll('li')).toHaveLength(2);
  expect(host.querySelector('img')).toBeNull();
  expect(host.textContent).not.toContain('not mine');
  input('search', 'north');
  input('number', '1');
  expect(host.querySelectorAll('li')).toHaveLength(1);
  expect(host.textContent).toContain('<img>');
  input('search', 'high');
  expect(host.querySelector('li')).toBeNull();
  input('number', '2');
  host.querySelector<HTMLButtonElement>('li button')?.click();
  expect(place).toHaveBeenCalledWith({
    v: 1,
    footprintM: [2, 2],
    parts: [part, canopy],
  });
});

it('refuses scripts, reports quota errors and preserves damaged data', () => {
  const { mount, host, storage, lastJob, save } = setup();
  const stop = mount();
  lastJob.mockReturnValueOnce({ ...tower, source: 'script' });
  save();
  expect(storage.setItem).not.toHaveBeenCalled();
  storage.setItem.mockImplementationOnce(() => {
    throw new Error('quota');
  });
  save();
  expect(host.querySelector('li')).toBeNull();
  expect(host.querySelector('[role=status]')?.textContent).toMatch(/could not save/i);
  stop();
  storage.getItem.mockReturnValue('{');
  mount();
  save();
  expect(storage.setItem).toHaveBeenCalledTimes(1);
});
