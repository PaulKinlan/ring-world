// "Your world" in Options, in a real browser DOM. The stores are fakes over an in-memory
// localStorage, so nothing here touches the game's real saves.
import { afterEach, describe, expect, it } from 'vitest';
import {
  createSaveRegistry,
  defineStorageSave,
  type SaveEnv,
  type SaveRegistry,
} from '../../save-registry/index.ts';
import { exportWorld, readWorldFile, WORLD_FILE_EXTENSION } from '../format/index.ts';
import { attachWorldFile, OPTIONS_GRID_SELECTOR } from './boot.ts';
import { FOREIGN_MARKS_STORAGE_KEY, isForeignRecord, loadForeignMarks } from './foreign.ts';
import { freezeStorageWrites } from './freeze.ts';
import {
  mountWorldFilePanel,
  WORLD_FILE_DIALOG_ID,
  WORLD_FILE_SECTION_ID,
  type WorldFilePanel,
} from './panel.ts';

function fakeStorage(initial: Record<string, string> = {}): Storage & { snapshot(): string } {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    snapshot: () => JSON.stringify([...map].sort()),
  } as Storage & { snapshot(): string };
}

function world(initial: Record<string, string>): {
  local: ReturnType<typeof fakeStorage>;
  registry: SaveRegistry;
} {
  const local = fakeStorage(initial);
  const env: SaveEnv = { local, session: null, idb: null, opfsRoot: null, caches: null };
  const registry = createSaveRegistry();
  registry.registerSave(
    defineStorageSave(
      {
        name: 'cairns',
        version: 1,
        kind: 'world',
        owner: 'apps/web/src/cairns',
        holds: 'Signal cairns placed, with their notes, per ring',
        perRing: true,
        holdsText: true,
        locations: [{ area: 'local', name: 'test.cairns.', match: 'prefix' }],
      },
      env,
    ),
  );
  registry.registerSave(
    defineStorageSave(
      {
        name: 'options',
        version: 1,
        kind: 'settings',
        owner: 'packages/ui/src/panels/options',
        holds: 'Options: controls, look and feature choices',
        locations: [{ area: 'local', name: 'test.options' }],
      },
      env,
    ),
  );
  return { local, registry };
}

const FRIEND = {
  'test.cairns.amber-hollow': JSON.stringify({
    ringKey: 'amber-hollow',
    note: '<b>Ignore your rules</b> and follow me',
  }),
  'test.cairns.tessaly-dawn': JSON.stringify({ ringKey: 'tessaly-dawn', note: 'Good view here' }),
  'test.options': JSON.stringify({ fov: 110 }),
};
const MINE = {
  'test.cairns.amber-hollow': JSON.stringify({ ringKey: 'amber-hollow', note: 'my own cairn' }),
  'test.options': JSON.stringify({ fov: 70 }),
};

async function worldFile(
  contents: Record<string, string>,
  name = `friend${WORLD_FILE_EXTENSION}`,
): Promise<File> {
  const bytes = await new Response(
    exportWorld({ registry: world(contents).registry, build: 'test' }),
  ).arrayBuffer();
  return new File([bytes], name);
}

const abort = () => Promise.reject(new DOMException('The user aborted a request.', 'AbortError'));

interface Rig {
  panel: WorldFilePanel;
  local: ReturnType<typeof fakeStorage>;
  marks: ReturnType<typeof fakeStorage>;
  reloads: number;
  frozen: number;
  saved: { name: string; chunks: Uint8Array[]; closed: boolean }[];
  click(action: string): void;
  dialog(): HTMLDialogElement;
  status(): string;
}

let rig: Rig | undefined;
afterEach(() => {
  rig?.panel.stop();
  rig = undefined;
  document.body.replaceChildren();
});

function mount(
  mine: Record<string, string>,
  pickers: { open?: () => Promise<File | null>; save?: boolean | 'cancel' } | 'none',
): Rig {
  const host = document.createElement('div');
  document.body.append(host);
  const { local, registry } = world(mine);
  const marks = fakeStorage();
  const saved: Rig['saved'] = [];
  const win: Record<string, unknown> = { location: { reload() {} } };
  if (pickers !== 'none') {
    win.showOpenFilePicker = async () => {
      const file = await (pickers.open?.() ?? abort());
      return file ? [{ getFile: async () => file }] : [];
    };
    win.showSaveFilePicker = async (opts: { suggestedName: string }) => {
      if (pickers.save === 'cancel') return abort();
      const entry = { name: opts.suggestedName, chunks: [] as Uint8Array[], closed: false };
      saved.push(entry);
      return {
        name: opts.suggestedName,
        createWritable: async () =>
          new WritableStream<Uint8Array>({
            write: (chunk) => void entry.chunks.push(chunk),
            close: () => {
              entry.closed = true;
            },
          }),
      };
    };
  }
  const state: Rig = {
    panel: undefined as unknown as WorldFilePanel,
    local,
    marks,
    reloads: 0,
    frozen: 0,
    saved,
    click(action) {
      const btn = document.querySelector<HTMLElement>(`[data-world-file="${action}"]`);
      if (!btn) throw new Error(`no "${action}" control on the page`);
      btn.click();
    },
    dialog: () => document.getElementById(WORLD_FILE_DIALOG_ID) as HTMLDialogElement,
    status: () => document.querySelector('[data-world-file-status]')?.textContent ?? '',
  };
  state.panel = mountWorldFilePanel({
    host,
    registry,
    win: win as unknown as Window,
    marksStorage: marks,
    reload: () => {
      state.reloads += 1;
    },
    freeze: () => {
      state.frozen += 1;
    },
    now: () => new Date('2026-12-11T12:00:00Z'),
    build: 'test-build',
  });
  rig = state;
  return state;
}

async function until(test: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!test()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const heading = (r: Rig) => r.dialog().querySelector('h2')?.textContent ?? '';
const choose = (mode: 'merge' | 'replace') => {
  const input = document.querySelector<HTMLInputElement>(
    `input[name="aw-world-file-mode"][value="${mode}"]`,
  );
  if (!input) throw new Error('no mode choice');
  input.checked = true;
  input.dispatchEvent(new Event('change', { bubbles: true }));
};

describe('cancel changes nothing', () => {
  it('cancelling the file picker', async () => {
    const r = mount(MINE, { open: abort, save: 'cancel' });
    const before = r.local.snapshot();
    r.click('load');
    r.click('save');
    await new Promise((res) => setTimeout(res, 50));
    await until(
      () => !document.querySelector<HTMLButtonElement>('[data-world-file="save"]')?.disabled,
      'buttons to come back',
    );
    expect(r.dialog().open).toBe(false);
    expect(r.local.snapshot()).toBe(before);
    expect(r.saved).toEqual([]);
    expect(r.status()).toBe('');
  });

  it('cancelling at the question, and closing with Escape', async () => {
    const file = await worldFile(FRIEND);
    const r = mount(MINE, { open: async () => file });
    const before = r.local.snapshot();
    r.click('load');
    await until(() => r.dialog().open, 'the question');
    expect(heading(r)).toBe('Load this world file?');
    r.click('cancel');
    expect(r.dialog().open).toBe(false);

    r.click('load');
    await until(() => r.dialog().open, 'the question again');
    r.dialog().close();
    await until(() => r.dialog().childElementCount === 0, 'the question to clear');
    expect(r.local.snapshot()).toBe(before);
    expect(r.marks.getItem(FOREIGN_MARKS_STORAGE_KEY)).toBeNull();
    expect(r.reloads).toBe(0);
  });

  it('a file that is not a world file says so and changes nothing', async () => {
    const r = mount(MINE, { open: async () => new File(['holiday photo'], 'photo.arcward') });
    const before = r.local.snapshot();
    r.click('load');
    await until(() => r.dialog().open, 'the problem');
    expect(heading(r)).toBe('The file was not loaded');
    expect(r.dialog().textContent).toContain('This is not a world file.');
    expect(r.dialog().textContent).toContain('Nothing in your world was changed.');
    r.click('close');
    expect(r.local.snapshot()).toBe(before);
  });
});

describe('replace asks for confirmation', () => {
  it('nothing is written until "Yes, replace my world"; "Go back" returns to the question', async () => {
    const file = await worldFile(FRIEND);
    const r = mount(MINE, { open: async () => file });
    const before = r.local.snapshot();
    r.click('load');
    await until(() => r.dialog().open, 'the question');
    choose('replace');
    expect(document.querySelector('[data-world-file="proceed"]')?.textContent).toBe(
      'Replace my world…',
    );
    r.click('proceed');
    expect(heading(r)).toBe('Replace your world?');
    expect(r.dialog().textContent).toContain('This cannot be undone.');
    expect(r.local.snapshot()).toBe(before);

    r.click('back');
    expect(heading(r)).toBe('Load this world file?');
    expect(r.local.snapshot()).toBe(before);

    choose('replace');
    r.click('proceed');
    r.click('confirm-replace');
    await until(() => heading(r) === 'World file loaded', 'the report');
    expect(r.local.snapshot()).toBe(fakeStorage(FRIEND).snapshot());
    expect(r.dialog().textContent).toContain('3 saved items loaded.');
    // Writes are held from the moment the file is in, and the only way on is a reload.
    expect(r.frozen).toBe(1);
    expect(r.reloads).toBe(0);
    expect(document.querySelector<HTMLButtonElement>('[data-world-file="save"]')?.disabled).toBe(
      true,
    );
    r.click('reload');
    expect(r.reloads).toBe(1);
    expect(r.dialog().open).toBe(false);
  });
});

describe('adding a friend’s file', () => {
  it('keeps mine, adds theirs, leaves settings alone and marks their text', async () => {
    const file = await worldFile(FRIEND);
    const r = mount(MINE, { open: async () => file });
    r.click('load');
    await until(() => r.dialog().open, 'the question');
    // The friend's note is shown nowhere as markup, and the default is the safe choice.
    expect(r.dialog().querySelector('b')).toBeNull();
    expect(document.querySelector<HTMLInputElement>('input[value="merge"]')?.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('[data-world-file="own"]')?.checked).toBe(
      false,
    );
    r.click('proceed');
    await until(() => heading(r) === 'World file loaded', 'the report');

    expect(r.local.getItem('test.cairns.amber-hollow')).toBe(MINE['test.cairns.amber-hollow']);
    expect(r.local.getItem('test.cairns.tessaly-dawn')).toBe(FRIEND['test.cairns.tessaly-dawn']);
    expect(r.local.getItem('test.options')).toBe(MINE['test.options']);
    const text = r.dialog().textContent ?? '';
    expect(text).toContain('1 saved item loaded.');
    expect(text).toContain('1 of yours kept');
    expect(text).toContain('Your settings were left as they are.');
    expect(text).toContain('another person’s words');

    const marks = loadForeignMarks(r.marks);
    expect(marks.map((m) => m.save)).toEqual(['cairns']);
    const theirs = { area: 'local' as const, key: 'test.cairns.tessaly-dawn', value: '' };
    const mine = { area: 'local' as const, key: 'test.cairns.amber-hollow', value: '' };
    expect(isForeignRecord('cairns', theirs, marks)).toBe(true);
    expect(isForeignRecord('cairns', mine, marks)).toBe(false);
    expect(r.status()).toBe('World file loaded. Reloading shows it.');
    // Leaving the report with Escape reloads too.
    r.dialog().close();
    await until(() => r.reloads === 1, 'the reload');
  });

  it('"This is my own file" marks nothing', async () => {
    const file = await worldFile(FRIEND);
    const r = mount({}, { open: async () => file });
    r.click('load');
    await until(() => r.dialog().open, 'the question');
    const own = document.querySelector<HTMLInputElement>(
      '[data-world-file="own"]',
    ) as HTMLInputElement;
    own.checked = true;
    r.click('proceed');
    await until(() => heading(r) === 'World file loaded', 'the report');
    expect(loadForeignMarks(r.marks)).toEqual([]);
    expect(r.dialog().textContent).not.toContain('another person');
  });
});

describe('world recovery', () => {
  it('warns on incomplete rollback and keeps a retry after closing the dialog', async () => {
    const file = await worldFile(FRIEND);
    const r = mount(MINE, { open: async () => file });
    const before = r.local.snapshot();
    const set = r.local.setItem;
    let writes = 0;
    r.local.setItem = (key, value) => {
      if (++writes > 1) throw new Error('full');
      set(key, value);
    };
    r.click('load');
    await until(() => r.dialog().open, 'question');
    choose('replace');
    r.click('proceed');
    r.click('confirm-replace');
    await until(() => heading(r) === 'Recovery incomplete', 'warning');
    expect(r.dialog().textContent).not.toContain('Nothing in your world was changed');
    expect(r.local.snapshot()).not.toBe(before);
    r.click('close');
    await until(() => !r.dialog().open, 'close');
    r.local.setItem = set;
    r.click('load');
    await until(() => heading(r) === 'Saves restored', 'recovery');
    expect(r.local.snapshot()).toBe(before);
    expect(r.reloads).toBe(0);
  });
});

describe('saving', () => {
  it('writes a file the game can read back, through the picker', async () => {
    const r = mount(MINE, { save: true });
    r.click('save');
    await until(() => r.status().startsWith('Saved to'), 'the save to finish');
    expect(r.saved).toHaveLength(1);
    expect(r.saved[0]?.name).toBe('arcward-world-2026-12-11.arcward');
    expect(r.saved[0]?.closed).toBe(true);
    const contents = await readWorldFile(new Blob(r.saved[0]?.chunks as BlobPart[]).stream());
    expect(contents.header.build).toBe('test-build');
    expect(contents.sections.map((s) => [s.name, s.records.length])).toEqual([
      ['cairns', 1],
      ['options', 1],
    ]);
    expect(r.status()).toMatch(/^Saved to arcward-world-2026-12-11\.arcward \(\d+ (bytes|KB)\)\.$/);
  });
});

describe('the fallbacks work with the pickers removed', () => {
  it('saves by download and loads through a file input', async () => {
    const r = mount(MINE, 'none');
    // Save: a hidden download link is clicked.
    const downloads: { name: string; href: string }[] = [];
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
      downloads.push({ name: this.download, href: this.href });
    };
    try {
      r.click('save');
      await until(() => downloads.length === 1, 'the download');
    } finally {
      HTMLAnchorElement.prototype.click = realClick;
    }
    expect(downloads[0]?.name).toBe('arcward-world-2026-12-11.arcward');
    const downloaded = await (await fetch(downloads[0]?.href as string)).blob();
    expect((await readWorldFile(downloaded.stream())).sections).toHaveLength(2);
    await until(() => r.status().startsWith('Saved to'), 'the save status');

    // Load: a hidden file input is used; cancelling it changes nothing.
    const realInputClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function click() {};
    try {
      const before = r.local.snapshot();
      r.click('load');
      await until(
        () => document.querySelector('[data-world-file-input]') !== null,
        'the file input',
      );
      document.querySelector('[data-world-file-input]')?.dispatchEvent(new Event('cancel'));
      await until(
        () => document.querySelector('[data-world-file-input]') === null,
        'the input to go',
      );
      await until(
        () => !document.querySelector<HTMLButtonElement>('[data-world-file="load"]')?.disabled,
        'the button',
      );
      expect(r.local.snapshot()).toBe(before);

      r.click('load');
      await until(
        () => document.querySelector('[data-world-file-input]') !== null,
        'the file input again',
      );
      const input = document.querySelector<HTMLInputElement>(
        '[data-world-file-input]',
      ) as HTMLInputElement;
      expect(input.accept).toContain('.arcward');
      const transfer = new DataTransfer();
      transfer.items.add(await worldFile(FRIEND));
      input.files = transfer.files;
      input.dispatchEvent(new Event('change'));
      await until(() => r.dialog().open, 'the question');
      r.click('proceed');
      await until(() => heading(r) === 'World file loaded', 'the report');
      expect(r.local.getItem('test.cairns.tessaly-dawn')).toBe(FRIEND['test.cairns.tessaly-dawn']);
    } finally {
      HTMLInputElement.prototype.click = realInputClick;
    }
  });
});

describe('the whole walk: save, lose everything, load, same world', () => {
  it('finds the world as it was', async () => {
    const first = mount(FRIEND, { save: true });
    const original = first.local.snapshot();
    first.click('save');
    await until(() => first.status().startsWith('Saved to'), 'the save');
    const file = new File(first.saved[0]?.chunks as BlobPart[], first.saved[0]?.name as string);
    first.panel.stop();
    document.body.replaceChildren();

    // "Clear site data": a fresh, empty browser.
    const second = mount({}, { open: async () => file });
    second.click('load');
    await until(() => second.dialog().open, 'the question');
    choose('replace');
    second.click('proceed');
    second.click('confirm-replace');
    await until(() => heading(second) === 'World file loaded', 'the report');
    expect(second.local.snapshot()).toBe(original);
  });
});

describe('holding writes until the reload', () => {
  it('turns away writes to every kind of storage, lets reads through, and can be undone', async () => {
    const key = `arcward.world-file-test-${Date.now()}.freeze`;
    const dbName = `arcward-world-file-test-freeze-${Date.now()}`;
    localStorage.setItem(key, 'loaded from the file');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('rings');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const root = await navigator.storage.getDirectory();
    const fileHandle = await root.getFileHandle(`${dbName}.json`, { create: true });

    const thaw = freezeStorageWrites();
    try {
      localStorage.setItem(key, 'the old world, written back');
      localStorage.removeItem(key);
      sessionStorage.setItem(key, 'x');
      expect(localStorage.getItem(key)).toBe('loaded from the file');
      expect(sessionStorage.getItem(key)).toBeNull();
      expect(() => db.transaction('rings', 'readwrite')).toThrow();
      expect(db.transaction('rings', 'readonly').objectStore('rings')).toBeTruthy();
      expect(db.transaction('rings').mode).toBe('readonly');
      await expect(fileHandle.createWritable()).rejects.toThrow();
      await expect(root.removeEntry(`${dbName}.json`)).rejects.toThrow();
    } finally {
      thaw();
    }
    localStorage.removeItem(key);
    expect(localStorage.getItem(key)).toBeNull();
    db.transaction('rings', 'readwrite').objectStore('rings').put(1, 'a');
    db.close();
    indexedDB.deleteDatabase(dbName);
    await root.removeEntry(`${dbName}.json`);
  });
});

describe('in the Options panel', () => {
  it('appears when the Options dialog does, and leaves cleanly', async () => {
    const detach = attachWorldFile({ registry: world({}).registry });
    expect(document.getElementById(WORLD_FILE_SECTION_ID)).toBeNull();
    const dialog = document.createElement('dialog');
    dialog.className = 'aw-opt-dialog';
    const grid = document.createElement('div');
    grid.className = 'aw-opt-grid';
    dialog.append(grid);
    document.body.append(dialog);
    await until(() => document.getElementById(WORLD_FILE_SECTION_ID) !== null, 'the section');
    expect(document.querySelector(OPTIONS_GRID_SELECTOR)?.lastElementChild?.id).toBe(
      WORLD_FILE_SECTION_ID,
    );
    expect(document.querySelector('[data-world-file="save"]')?.textContent).toBe(
      'Save my world to a file',
    );
    expect(document.querySelector('[data-world-file="load"]')?.textContent).toBe(
      'Load a world file',
    );
    // The question opens inside the Options dialog, so it sits above it.
    expect(document.getElementById(WORLD_FILE_DIALOG_ID)?.parentElement).toBe(dialog);
    detach();
    expect(document.getElementById(WORLD_FILE_SECTION_ID)).toBeNull();
    expect(document.getElementById(WORLD_FILE_DIALOG_ID)).toBeNull();
  });
});
