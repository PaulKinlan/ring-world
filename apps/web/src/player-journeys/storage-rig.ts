// Isolated disposable storage, DOM fakes, fault injection, and failure reporting (`#5992`).
import type { RingPos, RingSpec } from '@arcward/core';
import type { App, AppRingUpdate } from '../app.ts';
import {
  createSaveRegistry,
  defineStorageSave,
  type SaveEnv,
  type SaveRegistry,
} from '../save-registry/index.ts';
import type { JourneyFailureDetail, JourneyScenarioId, JourneyStepTrace } from './types.ts';

export interface IsolatedStorage extends Storage {
  readonly map: Map<string, string>;
  writes: number;
  snapshot(): string;
}

/** Creates an isolated, disposable in-memory `Storage` for one player profile. */
export function createIsolatedStorage(initial: Record<string, string> = {}): IsolatedStorage {
  const map = new Map<string, string>(Object.entries(initial));
  const store: IsolatedStorage = {
    map,
    writes: 0,
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.writes += 1;
      map.set(key, String(value));
    },
    removeItem(key: string) {
      map.delete(key);
    },
    snapshot() {
      return JSON.stringify([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
    },
  };
  return store;
}

export interface StorageFaultHandle {
  clearFault(): void;
}

/** Wraps `setItem` on a test storage instance with a bounded fault predicate and explicit restore. */
export function injectStorageWriteFault(
  storage: Storage,
  onSetItem: (key: string, value: string, original: Storage['setItem']) => void,
): StorageFaultHandle {
  const original = storage.setItem.bind(storage);
  let active = true;
  storage.setItem = (key: string, value: string) => {
    if (!active) {
      original(key, value);
      return;
    }
    onSetItem(key, value, original);
  };
  return {
    clearFault() {
      if (!active) return;
      active = false;
      storage.setItem = original;
    },
  };
}

export function createTestSaveEnv(local: Storage): SaveEnv {
  return { local, session: null, idb: null, opfsRoot: null, caches: null };
}

/** Minimal two-store `SaveRegistry` (per-ring cairns + settings) matching `world-file` tests. */
export function createTwoStoreSaveWorld(initial: Record<string, string> = {}): {
  readonly local: IsolatedStorage;
  readonly registry: SaveRegistry;
} {
  const local = createIsolatedStorage(initial);
  const env = createTestSaveEnv(local);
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

export class FakeDomElement {
  readonly tagName: string;
  id = '';
  className = '';
  textContent = '';
  hidden = false;
  open = false;
  disabled = false;
  value = '';
  type = '';
  href = '';
  download = '';
  rel = '';
  placeholder = '';
  readonly style: Record<string, string> & { setProperty(prop: string, value: string): void } =
    Object.assign(Object.create(null) as Record<string, string>, {
      setProperty(this: Record<string, string>, prop: string, value: string) {
        this[prop] = value;
      },
    });
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeDomElement[] = [];
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Set<(ev: Event) => void>>();
  private readonly onDownload?: (download: string, href: string) => void;

  constructor(tag: string, onDownload?: (download: string, href: string) => void) {
    this.tagName = tag.toUpperCase();
    this.onDownload = onDownload;
  }

  readonly classList = {
    add: (...names: string[]) => {
      for (const n of names) this.classes.add(n);
      this.className = [...this.classes].join(' ');
    },
    remove: (...names: string[]) => {
      for (const n of names) this.classes.delete(n);
      this.className = [...this.classes].join(' ');
    },
    toggle: (name: string, force?: boolean) => {
      const on = force ?? !this.classes.has(name);
      if (on) this.classes.add(name);
      else this.classes.delete(name);
      this.className = [...this.classes].join(' ');
      return on;
    },
    contains: (name: string) => this.classes.has(name),
  };

  get firstChild(): FakeDomElement | null {
    return this.children[0] ?? null;
  }

  append(...nodes: FakeDomElement[]): void {
    this.children.push(...nodes);
  }

  appendChild<T extends FakeDomElement>(node: T): T {
    this.children.push(node);
    return node;
  }

  removeChild<T extends FakeDomElement>(node: T): T {
    const idx = this.children.indexOf(node);
    if (idx >= 0) this.children.splice(idx, 1);
    return node;
  }

  replaceChildren(...nodes: FakeDomElement[]): void {
    this.children.length = 0;
    this.children.push(...nodes);
  }

  remove(): void {}

  setAttribute(key: string, value: string): void {
    this.attrs.set(key, String(value));
  }

  getAttribute(key: string): string | null {
    return this.attrs.get(key) ?? null;
  }

  removeAttribute(key: string): void {
    this.attrs.delete(key);
  }

  addEventListener(type: string, fn: (ev: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: Event) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: Event): boolean {
    for (const fn of this.listeners.get(ev.type) ?? []) {
      fn(ev);
    }
    return true;
  }

  click(): void {
    if (this.tagName === 'A' && this.download) {
      this.onDownload?.(this.download, this.href);
    }
    this.dispatchEvent(new Event('click'));
  }

  showModal(): void {
    this.open = true;
  }

  close(): void {
    this.open = false;
  }

  focus(): void {}
  contains(): boolean {
    return false;
  }
  closest(): null {
    return null;
  }

  findAll(predicate: (el: FakeDomElement) => boolean): FakeDomElement[] {
    const out: FakeDomElement[] = [];
    if (predicate(this)) out.push(this);
    for (const child of this.children) {
      out.push(...child.findAll(predicate));
    }
    return out;
  }

  findButton(label: string): FakeDomElement | undefined {
    return this.findAll((el) => el.tagName === 'BUTTON' && el.textContent === label)[0];
  }
}

export class FakeDomDocument extends EventTarget {
  readonly head: FakeDomElement;
  readonly body: FakeDomElement;
  readonly documentElement: FakeDomElement;
  readonly createdByTag = new Map<string, FakeDomElement[]>();
  readonly downloaded: Array<{ readonly download: string; readonly href: string }> = [];
  visibilityState: 'visible' | 'hidden' = 'visible';
  activeElement: FakeDomElement | null = null;

  constructor() {
    super();
    const recordDownload = (download: string, href: string) => {
      this.downloaded.push({ download, href });
    };
    this.head = new FakeDomElement('head', recordDownload);
    this.body = new FakeDomElement('body', recordDownload);
    this.documentElement = new FakeDomElement('html', recordDownload);
  }

  createElement(tag: string): FakeDomElement {
    const el = new FakeDomElement(tag, (download, href) => {
      this.downloaded.push({ download, href });
    });
    const list = this.createdByTag.get(tag) ?? [];
    list.push(el);
    this.createdByTag.set(tag, list);
    return el;
  }

  createElementNS(_namespace: string, tag: string): FakeDomElement {
    return this.createElement(tag);
  }

  getElementById(id: string): FakeDomElement | null {
    return (
      this.head.findAll((el) => el.id === id)[0] ??
      this.body.findAll((el) => el.id === id)[0] ??
      null
    );
  }

  querySelectorAll(selector: string): FakeDomElement[] {
    const match = (el: FakeDomElement): boolean => {
      if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
      if (selector.startsWith('#')) return el.id === selector.slice(1);
      return el.tagName.toLowerCase() === selector.toLowerCase();
    };
    return [...this.head.findAll(match), ...this.body.findAll(match)];
  }

  querySelector(selector: string): FakeDomElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export interface TestAppHarness {
  readonly app: App;
  setRing(spec: RingSpec, pos: RingPos): void;
  setPos(pos: RingPos, timeS?: number): void;
  emitView(pos: RingPos, timeS: number, mode?: 'walk' | 'fly'): void;
  getRingListenerCount(): number;
  getViewListenerCount(): number;
}

/** Builds a minimal deterministic `App` harness for Node-level journey orchestration. */
export function createTestAppHarness(
  initialSpec: RingSpec,
  initialPos: RingPos,
  activeFlags: readonly string[] = [],
): TestAppHarness {
  let curSpec = initialSpec;
  let curPos = initialPos;
  let curTimeS = 0;
  let curMode: 'walk' | 'fly' = 'walk';
  const flagSet = new Set(activeFlags);
  const ringListeners = new Set<(update: AppRingUpdate) => void>();
  const viewListeners = new Set<
    (m: { pos: RingPos; timeS: number; mode: 'walk' | 'fly' }) => void
  >();

  const app = {
    get spec() {
      return curSpec;
    },
    ringRealTime: false,
    flags: flagSet,
    readLiveView: () => ({
      tick: Math.round(curTimeS * 60),
      pos: curPos,
      look: [0, 0] as readonly [number, number],
    }),
    readCurrentView: () => ({
      pos: curPos,
      look: [0, 0] as readonly [number, number],
      timeS: curTimeS,
      mode: curMode,
    }),
    onRingChange: (fn: (update: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => {
        ringListeners.delete(fn);
      };
    },
    sim: {
      on: (
        type: string,
        fn: (m: { pos: RingPos; timeS: number; mode: 'walk' | 'fly' }) => void,
      ) => {
        if (type === 'view') {
          viewListeners.add(fn);
          return () => {
            viewListeners.delete(fn);
          };
        }
        return () => {};
      },
    },
  } as unknown as App;

  return {
    app,
    setRing(spec, pos) {
      curSpec = spec;
      curPos = pos;
      for (const fn of [...ringListeners]) {
        fn({ spec, urlChanged: true, seedChanged: true } as unknown as AppRingUpdate);
      }
    },
    setPos(pos, timeS = curTimeS) {
      curPos = pos;
      curTimeS = timeS;
    },
    emitView(pos, timeS, mode = 'walk') {
      curPos = pos;
      curTimeS = timeS;
      curMode = mode;
      for (const fn of [...viewListeners]) {
        fn({ pos, timeS, mode });
      }
    },
    getRingListenerCount() {
      return ringListeners.size;
    },
    getViewListenerCount() {
      return viewListeners.size;
    },
  };
}

export class JourneyAssertionError extends Error {
  readonly failure: JourneyFailureDetail;
  constructor(failure: JourneyFailureDetail) {
    super(
      `[${failure.scenario}] failed after "${failure.lastCompletedStep}" (seed=${failure.seed}): expected ${failure.expected}, observed ${failure.observed}`,
    );
    this.failure = failure;
  }
}

export function failJourney(
  scenario: JourneyScenarioId,
  lastCompletedStep: string,
  seed: string,
  expected: string,
  observed: string,
): never {
  throw new JourneyAssertionError({
    scenario,
    lastCompletedStep,
    seed,
    expected,
    observed,
  });
}

export function assertStep(
  condition: boolean,
  steps: JourneyStepTrace[],
  scenario: JourneyScenarioId,
  stepName: string,
  seed: string,
  expected: string,
  observed: string,
): void {
  if (!condition) {
    const last = steps.at(-1)?.name ?? 'start';
    failJourney(scenario, last, seed, expected, observed);
  }
  steps.push({ name: stepName, ok: true, detail: expected });
}
