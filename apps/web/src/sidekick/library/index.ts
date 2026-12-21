import { BLUEPRINT_MAX_PARTS, type Blueprint, isBlueprint } from '@arcward/core';
import { listSaves, type SaveRegistry } from '../../save-registry/index.ts';

const LIBRARY_OWNER = 'apps/web/src/sidekick/library';
const MAX_TAG_CHARS = 160;
const MAX_LIBRARY_CHARS = 512 * 1024;

type LibraryStorage = Pick<Storage, 'getItem' | 'setItem'>;
interface Entry {
  ownerId: string;
  id: string;
  blueprint: Blueprint;
}

interface Options {
  flags: readonly string[];
  ownerId: string;
  storage?: LibraryStorage;
  registry?: Pick<SaveRegistry, 'listSaves'>;
  /** The current owner's last actual result, not the requested plan. */
  lastJob(): unknown;
  /** Queue through the owner's normal validated build path at the current target. */
  place(blueprint: Blueprint): boolean;
}

function validEntry(entry: unknown): entry is Entry {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    'ownerId' in entry &&
    typeof entry.ownerId === 'string' &&
    'id' in entry &&
    typeof entry.id === 'string' &&
    'blueprint' in entry &&
    isBlueprint(entry.blueprint) &&
    (entry.blueprint.tags?.join(',').length ?? 0) <= MAX_TAG_CHARS
  );
}

function read(storage: LibraryStorage, key: string): Entry[] {
  const raw = storage.getItem(key);
  if (raw === null) return [];
  if (raw.length <= MAX_LIBRARY_CHARS) {
    const data: unknown = JSON.parse(raw);
    if (Array.isArray(data) && data.every(validEntry)) return data;
  }
  throw new Error('Unreadable blueprint library');
}

/** One per owner panel. Remount when the active player changes. */
export function mountBlueprintLibrary(host: HTMLElement, options: Options): () => void {
  const { flags, ownerId } = options;
  if (!ownerId || !flags.includes('sidekick') || !flags.includes('sidekick-build')) return () => {};
  // The device-only registration owns the key. Never fall back to unregistered storage.
  const saves = options.registry ? options.registry.listSaves() : listSaves();
  const store = saves.find((save) => save.owner === LIBRARY_OWNER && save.kind === 'device');
  const location = store?.locations.find((loc) => loc.area === 'local' && loc.match !== 'prefix');
  if (!location) return () => {};
  const key = location.name;
  const panel = document.createElement('details');
  const title = document.createElement('summary');
  title.textContent = 'Private blueprints · this browser';
  panel.append(title);
  host.append(panel);
  const events = new AbortController();
  const { signal } = events;
  function input(type: string, caption: string) {
    const label = document.createElement('label');
    const field = document.createElement('input');
    field.type = type;
    field.autocomplete = 'off';
    // The surrounding sidekick HUD sizes all inputs as checkboxes.
    label.style.display = 'grid';
    field.style.inlineSize = '100%';
    field.style.boxSizing = 'border-box';
    field.style.blockSize = '2.75rem';
    field.style.font = 'inherit';
    label.append(caption, field);
    panel.append(label);
    return field;
  }
  const tags = input('text', 'Tags (comma separated) ');
  tags.maxLength = MAX_TAG_CHARS;
  const save = document.createElement('button');
  save.type = 'button';
  save.textContent = 'Save last build';
  panel.append(save);
  const search = input('search', 'Find by tag ');
  const count = input('number', 'Exact part count ');
  count.min = '1';
  count.max = String(BLUEPRINT_MAX_PARTS);
  const status = document.createElement('div');
  status.setAttribute('role', 'status');
  const list = document.createElement('ul');
  list.style.overflowWrap = 'anywhere';
  panel.append(status, list);
  let entries: Entry[] = [];
  function render() {
    const query = search.value.trim().toLowerCase();
    list.replaceChildren();
    for (const { id, blueprint } of entries) {
      const n = blueprint.parts.length;
      if (count.value && n !== count.valueAsNumber) continue;
      if (query && !blueprint.tags?.some((tag) => tag.toLowerCase().includes(query))) continue;
      const row = document.createElement('li');
      const place = document.createElement('button');
      place.type = 'button';
      place.dataset.id = id;
      place.textContent = 'Place';
      const description = `${blueprint.tags?.join(', ') || 'Untagged'} · ${n} ${n === 1 ? 'part' : 'parts'}`;
      place.setAttribute('aria-label', `Place ${description}`);
      row.append(description, ' ', place);
      list.append(row);
    }
    status.textContent =
      entries.length === 0 ? 'No saved blueprints.' : `${list.childElementCount} found.`;
  }
  const mine = (entry: Entry) => entry.ownerId === ownerId;
  let storage: LibraryStorage;
  try {
    storage = options.storage ?? window.localStorage;
    entries = read(storage, key).filter(mine);
    render();
  } catch {
    status.textContent = 'Could not open your library. Existing data was left untouched.';
    save.disabled = true;
    return () => panel.remove();
  }
  search.addEventListener('input', render, { signal });
  count.addEventListener('input', render, { signal });
  save.addEventListener(
    'click',
    () => {
      try {
        const result = options.lastJob();
        if (!isBlueprint(result)) {
          status.textContent = 'No completed build to save.';
          return;
        }
        const words = tags.value
          .split(',')
          .map((word) => word.trim())
          .filter(Boolean);
        const blueprint = { ...result, tags: [...new Set(words)] };
        const all = read(storage, key);
        all.unshift({ ownerId, id: crypto.randomUUID(), blueprint });
        const raw = JSON.stringify(all);
        if (raw.length > MAX_LIBRARY_CHARS || tags.value.length > MAX_TAG_CHARS) {
          status.textContent = 'Library full. This build was not saved.';
          return;
        }
        storage.setItem(key, raw);
        entries = all.filter(mine);
        tags.value = search.value = count.value = '';
        render();
        status.textContent = 'Blueprint saved.';
      } catch {
        status.textContent = 'Could not save. Check browser storage.';
      }
    },
    { signal },
  );
  list.addEventListener(
    'click',
    (event) => {
      if (!(event.target instanceof HTMLButtonElement)) return;
      const id = event.target.dataset.id;
      try {
        const entry = read(storage, key).find((item) => mine(item) && item.id === id);
        if (entry) {
          const { v, parts, footprintM } = entry.blueprint;
          if (options.place({ v, parts, footprintM })) {
            status.textContent = 'Build queued.';
            return;
          }
        }
      } catch {
        // Never echo storage contents or job details into error messages.
      }
      status.textContent = 'Could not place this blueprint.';
    },
    { signal },
  );
  return () => {
    events.abort();
    panel.remove();
  };
}
