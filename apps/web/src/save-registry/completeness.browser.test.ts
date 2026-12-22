// Opens the game, lets it start, and fails on any browser storage it used that is not in
// the save registry (task app-save-registry, #4912).
//
// Two views, because test files share one browser profile and run side by side:
// - Everything this page itself opened or wrote while the game ran (watched here). Strict:
//   every name must be registered.
// - Everything the browser lists afterwards, which also shows what the workers wrote. Other
//   test files' leftovers are in that list too, so only names that were not there before
//   the game started, follow the game's naming rule (they start with `arcward` or `aw-`)
//   and are not marked as a test's own (`-test-` in the name) are held to the registry.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  boot,
  installSkeletonTestLifecycle,
  sleep,
  until,
} from '../skeleton/skeleton-test-helpers.ts';
import { observeBrowserStorage } from './storage.ts';
import { createGameSaveRegistry } from './stores.ts';
import type { ObservedStore } from './types.ts';

const state = installSkeletonTestLifecycle();
const registry = createGameSaveRegistry();
const GAME_NAME = /^(arcward|aw-)/;
const TEST_NAME = /(^|[-.:_])test([-.:_]|$)/;

const used: ObservedStore[] = [];
const opfsCalls: { dir: FileSystemDirectoryHandle; name: string }[] = [];
const restores: (() => void)[] = [];

function watch<T extends object, K extends keyof T>(
  proto: T,
  method: K,
  seen: (self: unknown, args: unknown[]) => void,
): void {
  const original = proto[method] as unknown as (...args: unknown[]) => unknown;
  (proto as Record<K, unknown>)[method] = function (this: unknown, ...args: unknown[]) {
    try {
      seen(this, args);
    } catch {
      // Watching must never change what the game does.
    }
    return original.apply(this, args);
  };
  restores.push(() => {
    (proto as Record<K, unknown>)[method] = original;
  });
}

beforeAll(() => {
  watch(Storage.prototype, 'setItem', (self, [key]) => {
    used.push({ area: self === sessionStorage ? 'session' : 'local', name: String(key) });
  });
  watch(IDBFactory.prototype, 'open', (_self, [name]) => {
    used.push({ area: 'idb', name: String(name) });
  });
  watch(CacheStorage.prototype, 'open', (_self, [name]) => {
    used.push({ area: 'cache', name: String(name) });
  });
  for (const method of ['getDirectoryHandle', 'getFileHandle'] as const) {
    watch(FileSystemDirectoryHandle.prototype, method, (self, [name]) => {
      opfsCalls.push({ dir: self as FileSystemDirectoryHandle, name: String(name) });
    });
  }
});

afterAll(() => {
  for (const restore of restores.reverse()) restore();
});

const describeNames = (list: ObservedStore[]) =>
  [...new Set(list.map((o) => `${o.area}: ${o.name}`))].sort();

const HELP =
  'The game used browser storage that is not in apps/web/src/save-registry/stores.ts. ' +
  'Add an entry for each name (see the README in that folder).';

describe('everything the running game stores is registered', () => {
  it('boots the game with default stores and checks what it wrote', async () => {
    const before = new Set((await observeBrowserStorage()).map((o) => `${o.area}\n${o.name}`));
    // Keep the default page stores and real workers. The PLUMBING preset also
    // disables storage features such as app-atlas-store.
    const page = boot(state, ['no-render-hifi', 'no-render-terrain', 'no-render-atmosphere']);
    // The first sim view and the lazy store opens can arrive in either order.
    await until(
      () => page.views.length > 0 && (used.length > 0 || opfsCalls.length > 0),
      25_000,
      'a first sim view and a browser storage write or open',
    );
    // Let closing-tab handlers flush before listing worker storage.
    window.dispatchEvent(new Event('pagehide'));
    await sleep(500);

    // Which private file system calls were made on the root folder?
    const root = await navigator.storage.getDirectory();
    for (const call of opfsCalls) {
      if (await call.dir.isSameEntry(root).catch(() => false)) {
        used.push({ area: 'opfs', name: call.name });
      }
    }

    expect(describeNames(registry.findUnregistered(used)), HELP).toEqual([]);

    const listed = (await observeBrowserStorage()).filter(
      (o) =>
        GAME_NAME.test(o.name) && !TEST_NAME.test(o.name) && !before.has(`${o.area}\n${o.name}`),
    );
    expect(describeNames(registry.findUnregistered(listed)), HELP).toEqual([]);

    // The page did store something, so the check above was not looking at nothing.
    expect(used.length).toBeGreaterThan(0);
  }, 60_000);
});
