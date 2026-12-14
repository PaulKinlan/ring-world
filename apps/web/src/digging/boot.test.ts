// Deterministic unit, OPFS/IDB/memory persistence, hotkey guard, and measureBudget tests
// for `?flags=digging` runtime controller and lazy FeatureFlag (`apps/web/src/flags/digging.ts`).
import type { RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { MAX_DIG_RADIUS_M, MIN_DIG_RADIUS_M } from '@arcward/sim';
import { heightAt, type RingContext, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, AppRingUpdate } from '../app.ts';
import diggingFlag, { DIGGING_FLAG } from '../flags/digging.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import {
  attachDiggingBridge,
  DEFAULT_WEB_DIG_RADIUS_M,
  DEFAULT_WEB_DIG_STRENGTH,
  DIG_HOTKEY_CODE,
  DIG_MISS_LABEL,
  DIGGING_STATE_EVENT,
  type DiggingRenderSyncBatch,
  isDiggingSimPortMessage,
  resolveDigAimHit,
  shouldIgnoreDiggingHotkey,
} from './boot.ts';
import { hasSdfSurfaceCrossing, isDiggingRenderPortMessage } from './render-bridge.ts';
import {
  createDiggingStore,
  DIG_EDIT_LOG_STORE_VERSION,
  type DigOpfsDirectoryHandleLike,
  diggingFileNameForRingKey,
  sanitizeDiggingSave,
} from './store.ts';

function makeMockOpfs() {
  const files = new Map<string, string>();
  const makeDir = (prefix: string): DigOpfsDirectoryHandleLike => ({
    async getDirectoryHandle(name) {
      return makeDir(`${prefix}${name}/`);
    },
    async getFileHandle(name, opts) {
      const full = `${prefix}${name}`;
      if (!opts?.create && !files.has(full)) {
        const err = new Error('not found');
        err.name = 'NotFoundError';
        throw err;
      }
      return {
        async getFile() {
          const text = files.get(full);
          if (text === undefined) {
            const err = new Error('not found');
            err.name = 'NotFoundError';
            throw err;
          }
          return { text: async () => text };
        },
        async createWritable() {
          let buf = '';
          return {
            async write(data: string) {
              buf += data;
            },
            async close() {
              files.set(full, buf);
            },
          };
        },
      };
    },
  });
  const root = makeDir('');
  return { files, getOpfsRoot: async () => root };
}

function makeStubEnv(opts: { clean?: boolean; modalOpen?: boolean; withDom?: boolean } = {}) {
  const clean = opts.clean ?? false;
  const modalOpen = opts.modalOpen ?? false;
  const withDom = opts.withDom ?? true;
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const events: Array<{ type: string; detail: unknown }> = [];
  const appendedBody: Array<{
    className: string;
    attrs: Map<string, string>;
    textContent: string;
    hidden: boolean;
    removed: boolean;
  }> = [];

  const makeEl = (tag: string) => {
    const attrs = new Map<string, string>();
    const children: unknown[] = [];
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      type: '',
      textContent: '',
      hidden: false,
      style: { cssText: '', opacity: '' },
      removed: false,
      attrs,
      children,
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      addEventListener() {},
      removeEventListener() {},
      append(...nodes: unknown[]) {
        children.push(...nodes);
      },
      remove() {
        el.removed = true;
      },
    };
    return el;
  };

  const doc = {
    documentElement: {
      classList: { contains: (c: string) => clean && c === 'aw-clean' },
    },
    activeElement: null as unknown,
    querySelector: (selector: string) => {
      if (clean && selector === '.aw-ui.aw-clean') return {};
      if (modalOpen && selector === 'dialog[open]') return {};
      return null;
    },
    ...(withDom
      ? {
          body: {
            append(...nodes: unknown[]) {
              for (const n of nodes) appendedBody.push(n as (typeof appendedBody)[number]);
            },
          },
          createElement(tag: string) {
            return makeEl(tag);
          },
        }
      : {}),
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
      events.push({ type: ev.type, detail: ev.detail });
      const set = docListeners.get(ev.type);
      if (set) for (const fn of set) fn(ev);
      return true;
    },
  };

  const win = {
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
    dispatchKey(over: Partial<KeyboardEvent>) {
      const ev = {
        defaultPrevented: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        code: '',
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...over,
      };
      const set = winListeners.get('keydown');
      if (set) for (const fn of set) fn(ev);
      return ev;
    },
  };

  return { doc, win, events, appendedBody, winListeners };
}

function findDryLand(ctx: RingContext) {
  for (let ts0 = 0; ts0 < ctx.tilesAround0; ts0++) {
    const h = heightAt(ctx, ts0, 32, 0);
    if (h > ctx.waterLevelM + 2) {
      return { ts0, s: 32, u: 0, h };
    }
  }
  return { ts0: 0, s: 32, u: 0, h: heightAt(ctx, 0, 32, 0) };
}

function makeFakeApp(initialSpec: RingSpec) {
  let spec = initialSpec;
  const ctx = ringContext(initialSpec);
  const land = findDryLand(ctx);
  let pos = { ts0: land.ts0, s: land.s, u: land.u, h: land.h + 1.7 };
  let look: [number, number] = [0, -Math.PI / 3];
  let ringListener: ((next: AppRingUpdate) => void) | null = null;
  let simViewListener: ((m: { pos: typeof pos; look: [number, number] }) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    sim: {
      on(type: string, fn: (m: unknown) => void) {
        if (type === 'view') simViewListener = fn as typeof simViewListener;
        return () => {
          if (simViewListener === fn) simViewListener = null;
        };
      },
      send() {},
    },
    readLiveView: () => ({ tick: 1, pos, look }),
    readCurrentView: () => ({ pos, look, timeS: 0, mode: 'walk' as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    land,
    setPose(nextPos: typeof pos, nextLook: [number, number] = look) {
      pos = nextPos;
      look = nextLook;
    },
    emitSimView(nextPos: typeof pos, nextLook: [number, number]) {
      simViewListener?.({ pos: nextPos, look: nextLook });
    },
    swapRing(nextSpec: RingSpec) {
      spec = nextSpec;
      const nextCtx = ringContext(nextSpec);
      const nextLand = findDryLand(nextCtx);
      pos = { ts0: nextLand.ts0, s: nextLand.s, u: nextLand.u, h: nextLand.h + 1.7 };
      ringListener?.({
        spec: nextSpec,
        address: { ring: nextSpec.name, overrides: {}, flags: [DIGGING_FLAG] } as never,
        spawn: pos,
        look,
        timeS: 0,
        mode: 'walk',
        fromClass: 'small',
        toClass: nextSpec.ringClass,
        keepView: false,
      });
      return nextLand;
    },
  };
}

describe('digging flag & boot bridge (#516)', () => {
  it('registers ?flags=digging cleanly and transfers/closes both sim & render MessagePorts in configure()', () => {
    expect(diggingFlag.name).toBe(DIGGING_FLAG);
    const posted: Array<{ kind: string; msg: unknown }> = [];
    const boot: AppOptions = {
      canvas: {} as HTMLCanvasElement,
      message: {} as HTMLElement,
      workers: (kind) =>
        ({
          postMessage(msg: unknown) {
            posted.push({ kind, msg });
          },
        }) as unknown as Worker,
    };

    const cleanup = configureDeclarativeBoot(diggingFlag, boot);
    boot.workers?.('sim', 0);
    boot.workers?.('sim', 1);
    expect(posted.filter((p) => p.kind === 'sim').length).toBe(1);
    expect(isDiggingSimPortMessage(posted.find((p) => p.kind === 'sim')?.msg)).toBe(true);

    boot.workers?.('render', 0);
    boot.workers?.('render', 1);
    expect(posted.filter((p) => p.kind === 'render').length).toBe(1);
    expect(isDiggingRenderPortMessage(posted.find((p) => p.kind === 'render')?.msg)).toBe(true);
    cleanup?.();
  });

  it('guards KeyQ/Shift+Q hotkeys against inputs, open modal dialogs, modifiers, and .aw-clean', () => {
    const cleanEnv = makeStubEnv({ clean: true, withDom: false });
    expect(
      shouldIgnoreDiggingHotkey(
        {
          code: DIG_HOTKEY_CODE,
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        } as unknown as KeyboardEvent,
        cleanEnv.doc as unknown as Document,
      ),
    ).toBe(true);

    const modalEnv = makeStubEnv({ modalOpen: true, withDom: false });
    expect(
      shouldIgnoreDiggingHotkey(
        {
          code: DIG_HOTKEY_CODE,
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        } as unknown as KeyboardEvent,
        modalEnv.doc as unknown as Document,
      ),
    ).toBe(true);

    const normalEnv = makeStubEnv({ withDom: false });
    const d = normalEnv.doc as unknown as Document;
    expect(
      shouldIgnoreDiggingHotkey(
        {
          code: DIG_HOTKEY_CODE,
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: { tagName: 'INPUT', type: 'text' },
        } as unknown as KeyboardEvent,
        d,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreDiggingHotkey(
        {
          code: DIG_HOTKEY_CODE,
          defaultPrevented: false,
          repeat: false,
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        } as unknown as KeyboardEvent,
        d,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreDiggingHotkey(
        {
          code: DIG_HOTKEY_CODE,
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        } as unknown as KeyboardEvent,
        d,
      ),
    ).toBe(false);
    expect(
      shouldIgnoreDiggingHotkey(
        {
          code: DIG_HOTKEY_CODE,
          defaultPrevented: false,
          repeat: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: true,
          target: null,
        } as unknown as KeyboardEvent,
        d,
      ),
    ).toBe(false);
  });

  it('wires sim digging + fillPaddedChunk + MessagePort sync + Undo + Clear + ARIA live feedback', async () => {
    const { spec } = ringSpecFromName('dig-boot-test', { ringClass: 'small' });
    const fake = makeFakeApp(spec);
    const env = makeStubEnv({ withDom: true });
    const opfs = makeMockOpfs();
    const batches: DiggingRenderSyncBatch[] = [];
    const statuses: string[] = [];
    const channel = new MessageChannel();
    const portReceived: unknown[] = [];
    channel.port2.addEventListener('message', (e) => portReceived.push(e.data));
    channel.port2.start?.();

    const simChannel = new MessageChannel();
    const simReceived: unknown[] = [];
    simChannel.port2.addEventListener('message', (e) => simReceived.push(e.data));
    simChannel.port2.start?.();

    let clockMs = 1_000;
    const store = createDiggingStore({
      debounceMs: 0,
      getOpfsRoot: opfs.getOpfsRoot,
      indexedDB: null,
      eventTarget: null,
    });

    const controller = attachDiggingBridge(fake.app, {
      store,
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      renderPort: channel.port1,
      simPort: simChannel.port1,
      nowMs: () => clockMs,
      onRenderSync: (b) => batches.push(b),
      onStatusMessage: (s) => statuses.push(s),
    });

    await controller.ready;
    expect(controller.getTool().radiusM).toBe(DEFAULT_WEB_DIG_RADIUS_M);
    expect(controller.getTool().strength).toBe(DEFAULT_WEB_DIG_STRENGTH);
    expect(env.appendedBody.some((el) => el.attrs.get('aria-live') === 'polite')).toBe(true);
    const reticle = env.appendedBody.find((el) => el.attrs.get('data-dig-reticle') === 'true');
    expect(reticle).toBeDefined();
    expect(reticle?.hidden).toBe(true);

    // Shift+Q opens HUD & center aim reticle without modifying terrain.
    const shiftQ = env.win.dispatchKey({ code: 'KeyQ', shiftKey: true });
    expect(shiftQ.defaultPrevented).toBe(true);
    expect(controller.panelOpen).toBe(true);
    expect(reticle?.hidden).toBe(false);
    expect(reticle?.attrs.get('data-state')).toBe('hit');
    expect(controller.getAimStatus().label).toContain('Q to Dig (2.5 m)');
    expect(controller.getStats().editCount).toBe(0);

    // Unshifted KeyQ excavates at live gaze, emits padded density chunk + simPort applyOp, flashes reticle, and updates ARIA live.
    clockMs += 200;
    const keyQ = env.win.dispatchKey({ code: 'KeyQ', shiftKey: false });
    expect(keyQ.defaultPrevented).toBe(true);
    expect(reticle?.attrs.get('data-flash')).toBe('true');
    const statsAfterDig = controller.getStats();
    expect(statsAfterDig.editCount).toBe(1);
    expect(statsAfterDig.editedChunkCount).toBeGreaterThanOrEqual(1);
    expect(statsAfterDig.volumeByteLength).toBeGreaterThan(0);
    expect(statuses.at(-1)).toContain('Excavated');
    expect(batches.at(-1)?.upserts.length).toBeGreaterThanOrEqual(1);
    expect(batches.at(-1)?.upserts[0]?.size).toBe(18);
    expect(env.events.some((e) => e.type === DIGGING_STATE_EVENT)).toBe(true);

    await vi.waitFor(
      () => {
        expect(
          portReceived.some(
            (m) =>
              typeof m === 'object' && m !== null && (m as { type?: string }).type === 'syncChunks',
          ),
        ).toBe(true);
        expect(
          simReceived.some(
            (m) =>
              typeof m === 'object' && m !== null && (m as { type?: string }).type === 'applyOp',
          ),
        ).toBe(true);
      },
      { interval: 1 },
    );

    // Seam overlay toggle forwards cleanly.
    controller.setDebugSeamOverlay(true);
    await vi.waitFor(
      () =>
        expect(
          portReceived.some(
            (m) =>
              typeof m === 'object' &&
              m !== null &&
              (m as { type?: string; enabled?: boolean }).type === 'setSeamOverlay' &&
              (m as { enabled?: boolean }).enabled === true,
          ),
        ).toBe(true),
      { interval: 1 },
    );

    // Tool configuration clamps smoothly.
    const nextTool = controller.setTool({ kind: 'fill', radiusM: 99 });
    expect(nextTool.kind).toBe('fill');
    expect(nextTool.radiusM).toBe(MAX_DIG_RADIUS_M);
    expect(controller.setTool({ radiusM: 0.01 }).radiusM).toBe(MIN_DIG_RADIUS_M);

    // Undo reverts chunk completely and clears/removes pass + sim state.
    expect(controller.undo()).toBe(true);
    expect(controller.getStats().editCount).toBe(0);
    expect(controller.getStats().editedChunkCount).toBe(0);
    expect(controller.getStats().volumeByteLength).toBe(0);
    expect(statuses.at(-1)).toContain('Undid edit');

    await vi.waitFor(
      () =>
        expect(
          simReceived.some(
            (m) => typeof m === 'object' && m !== null && (m as { type?: string }).type === 'undo',
          ),
        ).toBe(true),
      { interval: 1 },
    );

    // Re-apply and clearAll resets cleanly (forwarding clear over simPort too).
    clockMs += 200;
    const hit2 = controller.digAtView();
    expect(hit2.applied).toBe(true);
    expect(controller.clearAll()).toBe(true);
    expect(controller.getStats().editedChunkCount).toBe(0);

    await vi.waitFor(
      () =>
        expect(
          simReceived.some(
            (m) => typeof m === 'object' && m !== null && (m as { type?: string }).type === 'clear',
          ),
        ).toBe(true),
      { interval: 1 },
    );

    controller.stop();
    expect(env.appendedBody.every((el) => el.removed)).toBe(true);
    channel.port2.close();
    simChannel.port2.close();
  });

  it('persists per-ring edit logs to OPFS across reload, swaps rings cleanly, and rejects tampered saves', async () => {
    const specA = ringSpecFromName('dig-persist-a', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('dig-persist-b', { ringClass: 'small' }).spec;
    const rkA = ringKey(specA);
    const rkB = ringKey(specB);

    const opfs = makeMockOpfs();
    const fake1 = makeFakeApp(specA);
    const env1 = makeStubEnv({ withDom: false }); // Also verifies minimal stub-doc resilience!
    const store1 = createDiggingStore({
      debounceMs: 0,
      getOpfsRoot: opfs.getOpfsRoot,
      indexedDB: null,
      eventTarget: null,
    });

    const c1 = attachDiggingBridge(fake1.app, {
      store: store1,
      doc: env1.doc as unknown as Document,
      win: env1.win as unknown as Window,
    });
    await c1.ready;

    const firstDig = c1.digAtView({ ignoreCadence: true });
    expect(firstDig.applied).toBe(true);
    await c1.flush();

    const expectedFile = `arcward-digging/${diggingFileNameForRingKey(rkA)}`;
    expect(opfs.files.has(expectedFile)).toBe(true);

    // Switching ring clears specA edits in memory without overwriting persisted specA OPFS file.
    fake1.swapRing(specB);
    await c1.ready;
    expect(c1.getStats().ringKey).toBe(rkB);
    expect(c1.getStats().editedChunkCount).toBe(0);
    await c1.flush();
    c1.stop();
    store1.dispose();

    // Fresh boot on specA must reload and replay the persisted edit + queue DiggingPass batches + restore SimWorker.
    const fake2 = makeFakeApp(specA);
    const env2 = makeStubEnv({ withDom: false });
    const replayedBatches: DiggingRenderSyncBatch[] = [];
    const simRestoreCh = new MessageChannel();
    const simRestored: unknown[] = [];
    simRestoreCh.port2.addEventListener('message', (e) => simRestored.push(e.data));
    simRestoreCh.port2.start?.();
    const store2 = createDiggingStore({
      debounceMs: 0,
      getOpfsRoot: opfs.getOpfsRoot,
      indexedDB: null,
      eventTarget: null,
    });

    const c2 = attachDiggingBridge(fake2.app, {
      store: store2,
      doc: env2.doc as unknown as Document,
      win: env2.win as unknown as Window,
      simPort: simRestoreCh.port1,
      onRenderSync: (b) => replayedBatches.push(b),
    });
    await c2.ready;
    expect(c2.getStats().editCount).toBe(1);
    expect(c2.getStats().editedChunkCount).toBeGreaterThanOrEqual(1);
    expect(replayedBatches.length).toBeGreaterThanOrEqual(1);
    await vi.waitFor(
      () =>
        expect(
          simRestored.some(
            (m) =>
              typeof m === 'object' &&
              m !== null &&
              (m as { type?: string; ops?: unknown[] }).type === 'restore' &&
              Array.isArray((m as { ops?: unknown[] }).ops) &&
              (m as { ops: unknown[] }).ops.length === 1,
          ),
        ).toBe(true),
      { interval: 1 },
    );
    c2.stop();
    simRestoreCh.port2.close();
    store2.dispose();

    // Tampered OPFS payloads must be rejected cleanly.
    const rejected: string[] = [];
    opfs.files.set(
      expectedFile,
      JSON.stringify({
        version: DIG_EDIT_LOG_STORE_VERSION,
        ringKey: rkB, // mismatched ringKey!
        updatedAtMs: 1,
        entries: [],
      }),
    );
    const store3 = createDiggingStore({
      debounceMs: 0,
      getOpfsRoot: opfs.getOpfsRoot,
      indexedDB: null,
      eventTarget: null,
      onRejected: (_rk, info) => rejected.push(info.reason),
    });
    expect(await store3.load(rkA)).toBeNull();
    expect(rejected).toEqual(['invalid-record']);
    expect(
      sanitizeDiggingSave(
        {
          version: DIG_EDIT_LOG_STORE_VERSION,
          ringKey: rkA,
          updatedAtMs: 0,
          entries: [
            {
              seq: 1,
              tick: 0,
              op: { kind: 'dig', centre: { ts0: 0, s: 0, u: 0, h: Number.NaN }, radiusM: 2 },
            },
          ],
        },
        rkA,
      ),
    ).toBeNull();
    store3.dispose();
  });

  it('meets Rule-9 budget for raycast dig + fillPaddedChunk extraction', async () => {
    const { spec } = ringSpecFromName('dig-budget', { ringClass: 'small' });
    const fake = makeFakeApp(spec);
    const env = makeStubEnv({ withDom: false });
    const store = createDiggingStore({
      debounceMs: 5000,
      getOpfsRoot: null,
      indexedDB: null,
      eventTarget: null,
    });
    const controller = attachDiggingBridge(fake.app, {
      store,
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
    });
    await controller.ready;

    // Warm store so steady-state measureBudget avoids one-time lazily initialized tables.
    controller.digAtView({ ignoreCadence: true });

    // Real budget <= 5 ms per interactive carve + padded remesh sync; Rule-9 10x CI limit = 50 ms.
    const m = await measureBudget(
      () => {
        controller.digAtView({ ignoreCadence: true });
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    console.info(
      `[web-digging-boot] digAtView + fillPaddedChunk sync: ${m.normalisedMs.toFixed(3)} ms (raw=${m.ms.toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(m.normalisedMs).toBeLessThan(50);

    controller.stop();
    store.dispose();
  });

  it('merges early edits with async OPFS restore, enforces cadence & no-hit, and falls back to memory cleanly', async () => {
    const { spec } = ringSpecFromName('dig-race-test', { ringClass: 'small' });
    const rk = ringKey(spec);
    const opfs = makeMockOpfs();
    const statuses: string[] = [];

    // Seed OPFS with one prior edit, then make load() resolve after one async tick.
    const ctx = ringContext(spec);
    const land = findDryLand(ctx);
    const seedFile = `arcward-digging/${diggingFileNameForRingKey(rk)}`;
    opfs.files.set(
      seedFile,
      JSON.stringify({
        version: DIG_EDIT_LOG_STORE_VERSION,
        ringKey: rk,
        updatedAtMs: 100,
        entries: [
          {
            seq: 1,
            tick: 1,
            op: {
              kind: 'dig',
              centre: { ts0: land.ts0, s: land.s, u: land.u, h: land.h },
              radiusM: 1.5,
            },
          },
        ],
      }),
    );

    const slowStore = createDiggingStore({
      debounceMs: 0,
      getOpfsRoot: async () => {
        await new Promise((r) => setTimeout(r, 2));
        return opfs.getOpfsRoot();
      },
      indexedDB: null,
      eventTarget: null,
    });

    const fake = makeFakeApp(spec);
    const env = makeStubEnv({ withDom: false });
    let clockMs = 1_000;
    const ctrl = attachDiggingBridge(fake.app, {
      store: slowStore,
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      nowMs: () => clockMs,
      onStatusMessage: (s) => statuses.push(s),
    });

    // Apply a local edit BEFORE async OPFS load finishes; both must survive after `ready`.
    clockMs += 200;
    const localH = heightAt(ctx, land.ts0, land.s + 3, land.u);
    fake.setPose({ ts0: land.ts0, s: land.s + 3, u: land.u, h: localH + 1.7 }, [0, -Math.PI / 3]);
    expect(ctrl.digAtView().applied).toBe(true);
    await ctrl.ready;
    expect(ctrl.getStats().editCount).toBe(2);

    // Cadence guard blocks consecutive shot within < 4 ticks (67 ms).
    clockMs += 10;
    const tooFast = ctrl.digAtView();
    expect(tooFast.applied).toBe(false);
    expect(tooFast.reason).toBe('cadence');
    expect(statuses.at(-1)).toBe('Brush cooling down.');

    // Looking straight up misses terrain cleanly.
    clockMs += 200;
    fake.setPose({ ts0: land.ts0, s: land.s, u: land.u, h: land.h + 1.7 }, [0, Math.PI / 2]);
    const skyMiss = ctrl.digAtView();
    expect(skyMiss.applied).toBe(false);
    expect(skyMiss.reason).toBe('no-hit');
    expect(statuses.at(-1)).toBe('No terrain within 16 m reach.');

    ctrl.stop();
    slowStore.dispose();

    // Failing OPFS + absent IDB degrades smoothly to `'memory'` backend without throwing.
    const memStore = createDiggingStore({
      debounceMs: 0,
      getOpfsRoot: async () => {
        throw new Error('OPFS blocked');
      },
      indexedDB: null,
      eventTarget: null,
    });
    expect(await memStore.load(rk)).toBeNull();
    expect(memStore.backend()).toBe('memory');
    memStore.save({
      version: DIG_EDIT_LOG_STORE_VERSION,
      ringKey: rk,
      updatedAtMs: 5,
      entries: [],
    });
    await memStore.flush();
    expect((await memStore.load(rk))?.version).toBe(DIG_EDIT_LOG_STORE_VERSION);
    memStore.dispose();
  });

  it('carves 3 consecutive holes (inside & adjacent to hole 1), avoids post-OPFS tick lockout, fixes nearby slope/pit raycast misses, opens HUD on direct Q, and skips 0-crossing ghost cutouts (#5781)', async () => {
    const { spec } = ringSpecFromName('rakar-heza', { ringClass: 'bishop' });
    const rk = ringKey(spec);
    const ctx = ringContext(spec);
    // Start pose from live rakar-heza playtest (downhill slope around yaw=-140 deg).
    const startH = heightAt(ctx, 0, 16.09, -374.03);
    const eyePos: RingPos = { ts0: 0, s: 16.09, u: -374.03, h: startH + 1.7 };

    const opfs = makeMockOpfs();
    // Seed OPFS with a prior edit recorded at a large historical tick (e.g. 50,000 ticks from a
    // previous 14-minute session) to prove post-restore digging never locks out on `cadence`.
    const priorCenter: RingPos = {
      ts0: 0,
      s: 40,
      u: -374.03,
      h: heightAt(ctx, 0, 40, -374.03),
    };
    opfs.files.set(
      `arcward-digging/${diggingFileNameForRingKey(rk)}`,
      JSON.stringify({
        version: DIG_EDIT_LOG_STORE_VERSION,
        ringKey: rk,
        updatedAtMs: 500_000,
        entries: [
          {
            seq: 1,
            tick: 50_000,
            op: { kind: 'dig', centre: priorCenter, radiusM: 2.0, strength: 1.0 },
          },
        ],
      }),
    );

    const fake = makeFakeApp(spec);
    fake.setPose(eyePos, [0, -0.55]);
    const env = makeStubEnv({ withDom: true });
    let clockMs = 1_000;
    const batches: DiggingRenderSyncBatch[] = [];
    const store = createDiggingStore({
      debounceMs: 0,
      getOpfsRoot: opfs.getOpfsRoot,
      indexedDB: null,
      eventTarget: null,
    });

    const ctrl = attachDiggingBridge(fake.app, {
      store,
      doc: env.doc as unknown as Document,
      win: env.win as unknown as Window,
      nowMs: () => clockMs,
      onRenderSync: (b) => batches.push(b),
    });
    await ctrl.ready;
    expect(ctrl.getStats().editCount).toBe(1);
    expect(ctrl.panelOpen).toBe(false);

    // 1. Direct unshifted `Q` without opening any menu first opens HUD + carves Hole #1 immediately
    //    (proving historical tick 50,000 did NOT freeze world.tick / cadence!).
    const keyQ1 = env.win.dispatchKey({ code: 'KeyQ', shiftKey: false });
    expect(keyQ1.defaultPrevented).toBe(true);
    expect(ctrl.panelOpen).toBe(true);
    expect(ctrl.getStats().editCount).toBe(2);

    // Verify 0-crossing all-solid / all-air ghost chunks are NEVER upserted in syncDirtyChunks.
    const hole1Batch = batches.at(-1);
    expect(hole1Batch).toBeDefined();
    expect(hole1Batch?.upserts.length).toBeGreaterThanOrEqual(1);
    for (const chunk of hole1Batch?.upserts ?? []) {
      expect(hasSdfSurfaceCrossing(chunk.sdf)).toBe(true);
    }

    // 2. Hole #2 INSIDE Hole #1 (same gaze -> hits deeper carved pit wall/floor after cadence).
    clockMs += 200;
    const aimInsidePit = ctrl.getAimStatus();
    expect(aimInsidePit.hit).toBe(true);
    expect(aimInsidePit.state).toBe('hit');
    const dig2 = ctrl.digAtView();
    expect(dig2.applied).toBe(true);
    expect(ctrl.getStats().editCount).toBe(3);

    // 3. Hole #3 ADJACENT to Hole #1 (shifted yaw, plus steep downward pitch -1.15).
    clockMs += 200;
    fake.setPose(eyePos, [0.55, -1.15]);
    const aimAdjacent = ctrl.getAimStatus();
    expect(aimAdjacent.hit).toBe(true);
    expect(aimAdjacent.state).toBe('hit');
    const dig3 = ctrl.digAtView();
    expect(dig3.applied).toBe(true);
    expect(ctrl.getStats().editCount).toBe(4);

    // 4. Downhill slope look on rakar-heza (yaw=-140 deg, pitch=-0.45 rad ~ -26 deg) must NOT
    //    falsely show `Too far · aim at ground within 16 m` when ground is right in front of feet.
    clockMs += 200;
    const downhillYaw = (-140 * Math.PI) / 180;
    fake.setPose(eyePos, [downhillYaw, -0.45]);
    const downhillAim = ctrl.getAimStatus();
    expect(downhillAim.hit).toBe(true);
    expect(downhillAim.label).not.toBe(DIG_MISS_LABEL);
    const digDownhill = ctrl.digAtView();
    expect(digDownhill.applied).toBe(true);
    expect(ctrl.getStats().editCount).toBe(5);

    // 5. Looking up at the sky or horizontally out over a valley still cleanly reports DIG_MISS_LABEL.
    const skyResolved = resolveDigAimHit(ctx, null, { pos: eyePos, yaw: downhillYaw, pitch: 0.4 });
    expect(skyResolved.hit.hit).toBe(false);
    const horizonResolved = resolveDigAimHit(ctx, null, {
      pos: eyePos,
      yaw: downhillYaw,
      pitch: 0,
    });
    expect(horizonResolved.hit.hit).toBe(false);
    fake.setPose(eyePos, [downhillYaw, 0.4]);
    expect(ctrl.getAimStatus().label).toBe(DIG_MISS_LABEL);

    // 6. Escape cleanly closes the HUD opened by direct Q.
    const escEv = env.win.dispatchKey({ key: 'Escape', code: 'Escape' });
    expect(escEv.defaultPrevented).toBe(true);
    expect(ctrl.panelOpen).toBe(false);

    ctrl.stop();
    store.dispose();
  });
});
