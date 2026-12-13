import { flushObs, initObs, stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountLazyFlag } from './frame-yield.ts';
import {
  extractChunkName,
  installStaleChunkRecovery,
  isStaleChunkError,
  reportIfStaleChunk,
  reportLazyImportError,
  reportWorkerError,
} from './stale-chunk.ts';

function makeFakeDom() {
  const listeners = new Map<string, Set<(ev: Event) => void>>();
  const headChildren: FakeElement[] = [];
  const bodyChildren: FakeElement[] = [];

  class FakeElement {
    id = '';
    className = '';
    type = '';
    textContent = '';
    hidden = false;
    readonly attrs = new Map<string, string>();
    readonly children: FakeElement[] = [];
    readonly clickHandlers: Array<() => void> = [];
    parentList: FakeElement[] | null = null;
    readonly tagName: string;
    constructor(tagName: string) {
      this.tagName = tagName;
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, v);
    }
    addEventListener(type: string, fn: () => void) {
      if (type === 'click') this.clickHandlers.push(fn);
    }
    append(...els: FakeElement[]) {
      for (const el of els) {
        el.parentList = this.children;
        this.children.push(el);
      }
    }
    appendChild(el: FakeElement) {
      const list =
        this.tagName === 'HEAD'
          ? headChildren
          : this.tagName === 'BODY'
            ? bodyChildren
            : this.children;
      el.parentList = list;
      list.push(el);
      return el;
    }
    remove() {
      if (!this.parentList) return;
      const idx = this.parentList.indexOf(this);
      if (idx >= 0) this.parentList.splice(idx, 1);
      this.parentList = null;
    }
    click() {
      for (const fn of this.clickHandlers) fn();
    }
  }

  const head = new FakeElement('HEAD');
  const body = new FakeElement('BODY');
  const doc = {
    head,
    body,
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    getElementById: (id: string) => headChildren.find((el) => el.id === id) ?? null,
  } as unknown as Document;

  const win = {
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, ev: Record<string, unknown>) {
      let prevented = false;
      const event = {
        type,
        preventDefault() {
          prevented = true;
        },
        ...ev,
      } as unknown as Event;
      for (const fn of listeners.get(type) ?? []) fn(event);
      return prevented;
    },
  };

  return { win, doc, headChildren, bodyChildren, listeners };
}

describe('stale-chunk deploy recovery (#5233)', () => {
  afterEach(() => {
    stopObs();
  });

  it('recognizes Chrome, Firefox, Safari, and Vite preload chunk errors only when online', () => {
    const chromeErr = new TypeError(
      'Failed to fetch dynamically imported module: https://arcward.app/assets/boot-B-3QJg8Y.js',
    );
    const ffErr = new TypeError(
      'error loading dynamically imported module: https://arcward.app/assets/dock-98aF21.js',
    );
    const safariErr = new TypeError('Importing a module script failed.');
    const cssErr = new Error('Unable to preload CSS for /assets/style-Ab12Cd.css');
    const mimeErr = new TypeError(
      'Failed to load module script: Expected a JavaScript module script but the server responded with a MIME type of "text/html".',
    );
    const regularErr = new TypeError('Cannot read properties of undefined');
    const preloadFetchErr = new TypeError('Failed to fetch');
    const preloadLoadFailed = new TypeError('Load failed');
    const preloadNetErr = new TypeError('NetworkError when attempting to fetch resource.');
    const preload404Err = new Error('GET https://arcward.app/assets/boot-Ab12Cd34.js 404');
    const linkErrEvent = { type: 'error', target: { tagName: 'LINK' } };

    expect(isStaleChunkError(chromeErr, { online: true })).toBe(true);
    expect(isStaleChunkError(ffErr, { online: true })).toBe(true);
    expect(isStaleChunkError(safariErr, { online: true })).toBe(true);
    expect(isStaleChunkError(cssErr, { online: true })).toBe(true);
    expect(isStaleChunkError(mimeErr, { online: true })).toBe(true);
    expect(isStaleChunkError(regularErr, { online: true })).toBe(false);
    expect(isStaleChunkError(chromeErr, { online: false })).toBe(false);

    // Preload-specific network/fetch/404/<link> errors match only when online + fromPreloadEvent.
    expect(isStaleChunkError(preloadFetchErr, { online: true })).toBe(false);
    expect(isStaleChunkError(preloadFetchErr, { online: true, fromPreloadEvent: true })).toBe(true);
    expect(isStaleChunkError(preloadFetchErr, { online: false, fromPreloadEvent: true })).toBe(
      false,
    );
    expect(isStaleChunkError(preloadLoadFailed, { online: true })).toBe(false);
    expect(isStaleChunkError(preloadLoadFailed, { online: true, fromPreloadEvent: true })).toBe(
      true,
    );
    expect(isStaleChunkError(preloadNetErr, { online: true })).toBe(false);
    expect(isStaleChunkError(preloadNetErr, { online: true, fromPreloadEvent: true })).toBe(true);
    expect(isStaleChunkError(preload404Err, { online: true })).toBe(false);
    expect(isStaleChunkError(preload404Err, { online: true, fromPreloadEvent: true })).toBe(true);
    expect(isStaleChunkError(linkErrEvent, { online: true })).toBe(false);
    expect(isStaleChunkError(linkErrEvent, { online: true, fromPreloadEvent: true })).toBe(true);

    expect(extractChunkName(chromeErr)).toBe('boot-B-3QJg8Y.js');
    expect(extractChunkName(cssErr)).toBe('style-Ab12Cd.css');
    expect(extractChunkName(safariErr)).toBeUndefined();
  });

  it('deduplicates 15 stale-chunk failures into 1 web.stale-chunk event, surfaces one reload notice, and cleans up on stop()', () => {
    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    initObs({
      thread: 'main',
      dev: true,
      port: {
        postMessage(batch: {
          records?: Array<{ k: string; n?: string; d?: Record<string, unknown> }>;
        }) {
          for (const r of batch?.records ?? []) records.push(r);
        },
      } as unknown as MessagePort,
    });

    const dom = makeFakeDom();
    const onReload = vi.fn();
    const recovery = installStaleChunkRecovery({
      win: dom.win as unknown as Window,
      doc: dom.doc,
      isOnline: () => true,
      onReload,
    });

    try {
      const err = new TypeError(
        'Failed to fetch dynamically imported module: https://arcward.app/assets/boot-B-3QJg8Y.js',
      );
      // vite:preloadError must NOT preventDefault() so Vite rejects the import() promise instead
      // of resolving undefined (#5286), while unhandledrejection still suppresses telemetry.
      expect(dom.win.dispatch('vite:preloadError', { payload: err })).toBe(false);
      expect(dom.win.dispatch('unhandledrejection', { reason: err })).toBe(true);
      for (let i = 0; i < 13; i++) {
        expect(reportIfStaleChunk(err, 'bare-launcher.test')).toBe(true);
      }
      // Genuine non-chunk errors are NOT swallowed.
      expect(reportIfStaleChunk(new Error('real bug'), 'bare-launcher.test')).toBe(false);
      expect(dom.win.dispatch('unhandledrejection', { reason: new Error('real rejection') })).toBe(
        false,
      );

      flushObs();
      const staleEvents = records.filter((r) => r.k === 'event' && r.n === 'web.stale-chunk');
      const errors = records.filter((r) => r.k === 'error');
      expect(staleEvents).toHaveLength(1);
      expect(staleEvents[0]?.d).toEqual({ source: 'vite-preload', chunk: 'boot-B-3QJg8Y.js' });
      expect(errors).toHaveLength(0);
      expect(recovery.interceptedCount).toBe(15);
      expect(recovery.reported).toBe(true);

      // Even if a Vite preload payload does not match browser regexes, the rethrown error object is
      // recognized on unhandledrejection and reportLazyImportError without emitting obs.error (#5286).
      const opaquePreloadErr = new Error('network reset during preload');
      expect(dom.win.dispatch('vite:preloadError', { payload: opaquePreloadErr })).toBe(false);
      expect(dom.win.dispatch('unhandledrejection', { reason: opaquePreloadErr })).toBe(true);
      reportLazyImportError(opaquePreloadErr, 'field-guide-flag');
      reportLazyImportError(new Error('genuine lazy failure'), 'soundscape-test');
      flushObs();
      expect(records.filter((r) => r.k === 'event' && r.n === 'web.stale-chunk')).toHaveLength(1);
      expect(records.filter((r) => r.k === 'error')).toHaveLength(1);

      // Exactly one non-blocking notice + one ref-counted stylesheet mounted.
      expect(dom.bodyChildren).toHaveLength(1);
      expect(dom.headChildren).toHaveLength(1);
      const notice = dom.bodyChildren[0];
      expect(notice?.attrs.get('role')).toBe('status');
      expect(notice?.hidden).toBe(false);

      // Dismiss hides without removing; a subsequent stale click re-shows cleanly; Reload triggers onReload.
      const reloadBtn = notice?.children[1];
      const dismissBtn = notice?.children[2];
      dismissBtn?.click();
      expect(notice?.hidden).toBe(true);
      expect(reportIfStaleChunk(err, 'flag.apply')).toBe(true);
      expect(notice?.hidden).toBe(false);
      expect(dom.bodyChildren).toHaveLength(1);
      reloadBtn?.click();
      expect(onReload).toHaveBeenCalledTimes(1);
    } finally {
      recovery.stop();
    }

    expect(dom.bodyChildren).toHaveLength(0);
    expect(dom.headChildren).toHaveLength(0);
    expect(dom.listeners.get('vite:preloadError')?.size ?? 0).toBe(0);
    expect(dom.listeners.get('unhandledrejection')?.size ?? 0).toBe(0);
    expect(
      reportIfStaleChunk(
        new TypeError('Failed to fetch dynamically imported module: /assets/x.js'),
      ),
    ).toBe(false);
  });

  it('rejects Vite __vitePreload cleanly instead of resolving undefined into .then() destructurers (#5286)', async () => {
    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    initObs({
      thread: 'main',
      dev: true,
      port: {
        postMessage(batch: {
          records?: Array<{ k: string; n?: string; d?: Record<string, unknown> }>;
        }) {
          for (const r of batch?.records ?? []) records.push(r);
        },
      } as unknown as MessagePort,
    });

    const dom = makeFakeDom();
    const recovery = installStaleChunkRecovery({
      win: dom.win as unknown as Window,
      doc: dom.doc,
      isOnline: () => true,
    });

    try {
      let enteredThen = false;
      const err = new TypeError(
        'Failed to fetch dynamically imported module: https://arcward.app/assets/stub-BEEFE9Fl.js',
      );
      const fakeVitePreload = async (): Promise<{ attachFieldGuide: () => void }> => {
        const prevented = dom.win.dispatch('vite:preloadError', { payload: err });
        if (!prevented) throw err;
        return undefined as unknown as { attachFieldGuide: () => void };
      };

      await fakeVitePreload()
        .then(({ attachFieldGuide }) => {
          enteredThen = true;
          attachFieldGuide();
        })
        .catch((caught: unknown) => {
          reportLazyImportError(caught, 'field-guide-flag');
        });

      flushObs();
      expect(enteredThen).toBe(false);
      expect(records.filter((r) => r.k === 'event' && r.n === 'web.stale-chunk')).toHaveLength(1);
      expect(records.filter((r) => r.k === 'error')).toHaveLength(0);
      expect(dom.bodyChildren).toHaveLength(1);
    } finally {
      recovery.stop();
    }
  });

  it('auto-reloads once per 60 s via reloadStorage, falls back to calm notice on cooldown, and suppresses mountLazyFlag obs.error (#5516)', async () => {
    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    initObs({
      thread: 'main',
      dev: true,
      port: {
        postMessage(batch: {
          records?: Array<{ k: string; n?: string; d?: Record<string, unknown> }>;
        }) {
          for (const r of batch?.records ?? []) records.push(r);
        },
      } as unknown as MessagePort,
    });

    const store = new Map<string, string>();
    const dom = makeFakeDom();
    const onReload = vi.fn();
    let nowMs = 1_700_000_000_000;

    const boot = installStaleChunkRecovery({
      win: dom.win as unknown as Window,
      doc: dom.doc,
      isOnline: () => true,
      autoReload: true,
      isBootFallback: true,
      reloadStorage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => {
          store.set(k, v);
        },
      },
      now: () => nowMs,
      onReload,
    });
    const session = installStaleChunkRecovery({
      win: dom.win as unknown as Window,
      doc: dom.doc,
      isOnline: () => true,
      autoReload: true,
      reloadStorage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => {
          store.set(k, v);
        },
      },
      now: () => nowMs,
      onReload,
    });

    try {
      const offerErr = new TypeError(
        'Failed to fetch dynamically imported module: https://arcward.app/assets/offer-ABCD1234.js',
      );
      // 1st hit: boot handler stays passive because session is active -> exactly 1 reload.
      dom.win.dispatch('vite:preloadError', { payload: offerErr });
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(dom.bodyChildren).toHaveLength(0);

      // 2nd hit within 60 s inside mountLazyFlag (`stings-*.js`, `boot-*.js`):
      // no reload loop, no onError spam, and calm reload notice surfaces.
      nowMs += 5_000;
      const flagOnError = vi.fn();
      const stingsErr = new TypeError(
        'Failed to fetch dynamically imported module: https://arcward.app/assets/stings-EF567890.js',
      );
      mountLazyFlag(
        () => Promise.reject(stingsErr),
        () => {},
        { onError: flagOnError },
      );
      const realBug = new Error('real init error');
      mountLazyFlag(
        () => Promise.reject(realBug),
        () => {},
        { onError: flagOnError },
      );
      await new Promise((r) => setTimeout(r, 15));

      expect(onReload).toHaveBeenCalledTimes(1);
      expect(flagOnError).toHaveBeenCalledTimes(1);
      expect(flagOnError).toHaveBeenCalledWith(realBug);
      expect(dom.bodyChildren).toHaveLength(1);

      flushObs();
      expect(
        records.filter((r) => r.k === 'event' && r.n === 'app.stale_chunk_reload'),
      ).toHaveLength(1);
      expect(records.filter((r) => r.k === 'event' && r.n === 'web.stale-chunk')).toHaveLength(1);
      expect(records.filter((r) => r.k === 'error')).toHaveLength(0);

      // Stopping session restores boot fallback handler cleanly without removing boot protection.
      session.stop();
      nowMs += 60_000;
      const bootErr = new TypeError(
        'Failed to fetch dynamically imported module: https://arcward.app/assets/boot-99887766.js',
      );
      dom.win.dispatch('vite:preloadError', { payload: bootErr });
      expect(onReload).toHaveBeenCalledTimes(2);
    } finally {
      session.stop();
      boot.stop();
    }
  });

  it('never misclassifies JS runtime evaluation crashes from vite:preloadError as stale chunks (#5621)', async () => {
    const producerCrash = new TypeError("Cannot read properties of undefined (reading 'producer')");
    const tdzCrash = new ReferenceError("Cannot access 'x' before initialization");
    const syntaxCrash = new SyntaxError(
      "The requested module '/assets/grid-Ab12Cd34.js' does not provide an export named 'producer'",
    );
    const rangeCrash = new RangeError('Maximum call stack size exceeded');
    const evalCrash = new EvalError('eval failed');
    const uriCrash = new URIError('URI malformed');
    const notFnCrash = new TypeError('attachFieldGuide is not a function');
    const nullObjCrash = new TypeError("null is not an object (evaluating 'state.producer')");
    const prop404Crash = new TypeError("Cannot read properties of undefined (reading '404')");
    const hash404Crash = new Error('Unexpected chunk state in /assets/grid-404.js');
    const plainBug = new Error('invariant violated during module eval');

    for (const err of [
      producerCrash,
      tdzCrash,
      syntaxCrash,
      rangeCrash,
      evalCrash,
      uriCrash,
      notFnCrash,
      nullObjCrash,
      prop404Crash,
      hash404Crash,
      plainBug,
      undefined,
      null,
      '',
      {},
    ]) {
      expect(isStaleChunkError(err, { online: true, fromPreloadEvent: true })).toBe(false);
      expect(isStaleChunkError(err, { online: true, fromPreloadEvent: false })).toBe(false);
    }

    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    initObs({
      thread: 'main',
      dev: true,
      port: {
        postMessage(batch: {
          records?: Array<{ k: string; n?: string; d?: Record<string, unknown> }>;
        }) {
          for (const r of batch?.records ?? []) records.push(r);
        },
      } as unknown as MessagePort,
    });

    const store = new Map<string, string>();
    const dom = makeFakeDom();
    const onReload = vi.fn();
    let nowMs = 1_700_000_000_000;
    const recovery = installStaleChunkRecovery({
      win: dom.win as unknown as Window,
      doc: dom.doc,
      isOnline: () => true,
      autoReload: true,
      reloadStorage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => {
          store.set(k, v);
        },
      },
      now: () => nowMs,
      onReload,
    });

    try {
      // Exact #5587 production crash forwarded through Vite's __vitePreload:
      // must NOT preventDefault, must NOT reload, must NOT show notice, must NOT emit web.stale-chunk,
      // and must reach obs.error on unhandledrejection / reportLazyImportError / mountLazyFlag.
      expect(dom.win.dispatch('vite:preloadError', { payload: producerCrash })).toBe(false);
      expect(dom.win.dispatch('unhandledrejection', { reason: producerCrash })).toBe(false);
      expect(dom.win.dispatch('vite:preloadError', { payload: tdzCrash })).toBe(false);
      expect(dom.win.dispatch('unhandledrejection', { reason: tdzCrash })).toBe(false);
      expect(dom.win.dispatch('vite:preloadError', { payload: syntaxCrash })).toBe(false);
      expect(dom.win.dispatch('vite:preloadError', { payload: undefined })).toBe(false);
      expect(dom.win.dispatch('vite:preloadError', {})).toBe(false);

      expect(onReload).not.toHaveBeenCalled();
      expect(store.size).toBe(0);
      expect(recovery.interceptedCount).toBe(0);
      expect(recovery.reported).toBe(false);
      expect(dom.bodyChildren).toHaveLength(0);

      reportLazyImportError(producerCrash, 'grid-chunk');
      const flagOnError = vi.fn();
      mountLazyFlag(
        () => Promise.reject(tdzCrash),
        () => {},
        { onError: flagOnError },
      );
      await new Promise((r) => setTimeout(r, 15));

      expect(flagOnError).toHaveBeenCalledTimes(1);
      expect(flagOnError).toHaveBeenCalledWith(tdzCrash);

      flushObs();
      expect(records.filter((r) => r.k === 'event' && r.n === 'web.stale-chunk')).toHaveLength(0);
      expect(
        records.filter((r) => r.k === 'event' && r.n === 'app.stale_chunk_reload'),
      ).toHaveLength(0);
      expect(records.filter((r) => r.k === 'error')).toHaveLength(1);

      // Genuine stale JS & CSS chunk failures via vite:preloadError still recover cleanly.
      const realStaleJs = new TypeError(
        'Failed to fetch dynamically imported module: https://arcward.app/assets/boot-Ab12Cd34.js',
      );
      const realStaleCss = new Error('Unable to preload CSS for /assets/style-Ab12Cd34.css');
      expect(dom.win.dispatch('vite:preloadError', { payload: realStaleJs })).toBe(false);
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(recovery.interceptedCount).toBe(1);

      nowMs += 5_000;
      expect(dom.win.dispatch('vite:preloadError', { payload: realStaleCss })).toBe(false);
      expect(dom.win.dispatch('unhandledrejection', { reason: realStaleCss })).toBe(true);
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(dom.bodyChildren).toHaveLength(1);

      flushObs();
      const staleEvents = records.filter((r) => r.k === 'event' && r.n === 'web.stale-chunk');
      expect(staleEvents).toHaveLength(1);
      expect(staleEvents[0]?.d).toEqual({ source: 'vite-preload', chunk: 'style-Ab12Cd34.css' });
      expect(
        records.filter((r) => r.k === 'event' && r.n === 'app.stale_chunk_reload'),
      ).toHaveLength(1);
      expect(records.filter((r) => r.k === 'error')).toHaveLength(1);
    } finally {
      recovery.stop();
    }
  });

  it('recovers from ErrorEvent worker/module chunk failures on window error and reportWorkerError without misclassifying runtime crashes (#5828)', () => {
    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    initObs({
      thread: 'main',
      dev: true,
      port: {
        postMessage(batch: {
          records?: Array<{ k: string; n?: string; d?: Record<string, unknown> }>;
        }) {
          for (const r of batch?.records ?? []) records.push(r);
        },
      } as unknown as MessagePort,
    });

    const store = new Map<string, string>();
    const dom = makeFakeDom();
    const onReload = vi.fn();
    let nowMs = 1_700_000_000_000;
    const recovery = installStaleChunkRecovery({
      win: dom.win as unknown as Window,
      doc: dom.doc,
      isOnline: () => true,
      autoReload: true,
      reloadStorage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => {
          store.set(k, v);
        },
      },
      now: () => nowMs,
      onReload,
    });

    try {
      // Real runtime errors on window 'error' (#5621) and plain DOM resource events must NOT recover.
      expect(
        dom.win.dispatch('error', {
          error: new TypeError("Cannot read properties of undefined (reading 'producer')"),
          message: "Uncaught TypeError: Cannot read properties of undefined (reading 'producer')",
          filename: 'https://arcward.app/assets/render-boot-BEjsw7QK.js',
        }),
      ).toBe(false);
      expect(
        dom.win.dispatch('error', {
          message: "Uncaught ReferenceError: Cannot access 'x' before initialization",
          filename: 'https://arcward.app/assets/boot-Ab12Cd34.js',
        }),
      ).toBe(false);
      expect(
        dom.win.dispatch('error', {
          error: new SyntaxError(
            "The requested module '/assets/grid-Ab12Cd34.js' does not provide an export named 'producer'",
          ),
        }),
      ).toBe(false);
      expect(dom.win.dispatch('error', {})).toBe(false);
      expect(
        reportWorkerError({ error: new TypeError('attachFieldGuide is not a function') }, 'render'),
      ).toBe(false);
      expect(onReload).not.toHaveBeenCalled();
      expect(recovery.interceptedCount).toBe(0);

      // Genuine stale worker boot chunk ErrorEvent on window 'error' triggers once-per-60s reload.
      const prodWindowErr = {
        error: new TypeError(
          'Failed to fetch dynamically imported module: https://arcward.app/assets/render-boot-BEjsw7QK.js',
        ),
        message:
          'Uncaught TypeError: Failed to fetch dynamically imported module: https://arcward.app/assets/render-boot-BEjsw7QK.js',
        filename: 'https://arcward.app/assets/render-11223344.js',
      };
      expect(dom.win.dispatch('error', prodWindowErr)).toBe(true);
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(recovery.interceptedCount).toBe(1);

      // Safari-style ErrorEvent (error: null, filename carries chunk) inside cooldown shows notice
      // and attributes chunk cleanly via filename without triggering a second reload.
      nowMs += 5_000;
      const safariErr = {
        error: null,
        message: 'Uncaught TypeError: Importing a module script failed.',
        filename: 'https://arcward.app/assets/render-boot-BEjsw7QK.js',
      };
      expect(dom.win.dispatch('error', safariErr)).toBe(true);
      expect(onReload).toHaveBeenCalledTimes(1);
      expect(recovery.interceptedCount).toBe(2);
      expect(dom.bodyChildren).toHaveLength(1);

      // Worker error hook recovers cleanly too.
      nowMs += 60_000;
      expect(
        reportWorkerError(
          {
            message:
              'Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".',
            filename: 'https://arcward.app/assets/sim-Ab12Cd34.js',
          },
          'sim',
        ),
      ).toBe(true);
      expect(onReload).toHaveBeenCalledTimes(2);

      flushObs();
      expect(
        records.filter((r) => r.k === 'event' && r.n === 'app.stale_chunk_reload'),
      ).toHaveLength(2);
      expect(records[0]?.d).toEqual({
        source: 'window-error',
        chunk: 'render-boot-BEjsw7QK.js',
      });
      const staleEvents = records.filter((r) => r.k === 'event' && r.n === 'web.stale-chunk');
      expect(staleEvents).toHaveLength(1);
      expect(staleEvents[0]?.d).toEqual({
        source: 'window-error',
        chunk: 'render-boot-BEjsw7QK.js',
      });
    } finally {
      recovery.stop();
    }

    // Listener is cleanly removed on stop().
    expect(
      dom.win.dispatch('error', {
        message:
          'Uncaught TypeError: Failed to fetch dynamically imported module: https://arcward.app/assets/render-boot-BEjsw7QK.js',
      }),
    ).toBe(false);
  });
});
