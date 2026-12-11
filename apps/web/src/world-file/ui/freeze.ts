// After a world file is loaded, the running game still holds the old world in memory and
// would write it back over the loaded one (most stores save a moment later, and again as
// the page closes). Until the page reloads, this page's writes to storage are turned away.
// Readers are untouched. Every store already survives a refused write (a full disk looks
// the same), so nothing else needs to know.

const refused = (): DOMException =>
  new DOMException(
    'Storage is held until the page reloads after loading a world file.',
    'InvalidStateError',
  );

/**
 * Turns away this page's writes to localStorage, sessionStorage, IndexedDB and the private
 * file system. Returns a function that allows them again (tests use it; the game reloads).
 */
export function freezeStorageWrites(win: Window & typeof globalThis = window): () => void {
  const undo: (() => void)[] = [];
  const replace = (
    proto: object | undefined,
    name: string,
    make: (original: (...a: unknown[]) => unknown) => unknown,
  ): void => {
    if (!proto) return;
    const target = proto as Record<string, unknown>;
    const original = target[name];
    if (typeof original !== 'function') return;
    target[name] = make(original as (...a: unknown[]) => unknown);
    undo.push(() => {
      target[name] = original;
    });
  };

  for (const name of ['setItem', 'removeItem', 'clear']) {
    replace(win.Storage?.prototype, name, () => function frozen(): void {});
  }
  replace(
    win.IDBDatabase?.prototype,
    'transaction',
    (original) =>
      function frozen(this: IDBDatabase, names: unknown, mode?: unknown, ...rest: unknown[]) {
        if (mode !== undefined && mode !== 'readonly') throw refused();
        return original.call(this, names, mode, ...rest);
      },
  );
  replace(
    win.IDBFactory?.prototype,
    'deleteDatabase',
    () =>
      function frozen() {
        throw refused();
      },
  );
  replace(
    win.FileSystemFileHandle?.prototype,
    'createWritable',
    () =>
      function frozen() {
        return Promise.reject(refused());
      },
  );
  replace(
    win.FileSystemDirectoryHandle?.prototype,
    'removeEntry',
    () =>
      function frozen() {
        return Promise.reject(refused());
      },
  );

  return () => {
    for (const fn of undo.reverse()) fn();
    undo.length = 0;
  };
}
