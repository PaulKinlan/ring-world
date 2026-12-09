// The per-thread recorder: one instance per thread (each worker loads its own copy of
// the module). Spans, histograms, counters, events and errors are buffered here and
// flushed over the thread's obs port, or straight to the hub on the main thread.
//
// Cost rule (08): with no port and no hub, every call returns at once. In hot paths
// `begin`/`end` and `Hist.add` write to typed arrays and never allocate.
import type { ObsPortMessage, ObsRecord, ThreadId } from '@arcward/core';
import { Hist } from './hist.ts';
import { scrubStack, scrubText, scrubUrl } from './scrub.ts';

export interface ObsInitOptions {
  thread: ThreadId;
  /** Where this thread's records go. Leave out on the main thread (the hub takes them). */
  port?: MessagePort;
  /** Spans are kept for 1 in this many frames (see `obs.frame`). Default 60. Errors are never sampled. */
  sampleEvery?: number;
  /** Development build: with nothing listening, events also print to this thread's console. */
  dev: boolean;
}

/** Records are flushed this often (ms). Errors flush at once. */
export const FLUSH_MS = 1000;
/** Histograms are summarised and reset this often (ms), plan section 10. */
export const HIST_FLUSH_MS = 5000;
/** Completed spans kept between flushes; more are dropped and counted. */
export const SPAN_CAPACITY = 4096;
/** Spans open at the same time on one thread. More are not recorded, and are counted. */
export const OPEN_SLOTS = 256;
/** Events and errors kept between flushes. */
const RECORD_CAPACITY = 1024;

type Deliver = (records: ObsRecord[]) => void;

// --- state (module-level so hot paths read plain variables) -------------------------
let thread: ThreadId = 'main';
let port: MessagePort | undefined;
let local: Deliver | undefined;
let dev = false;
let active = false;
let sampleEvery = 60;
let frameNo = 0;
let sampled = true;
let timer: ReturnType<typeof setInterval> | undefined;
let lastHistFlush = 0;
let flushDepth = 0;
const MAX_FLUSH_DEPTH = 4;

/** Distinct span names kept before overflowing to `obs.other` (fits Uint16Array indices). */
export const MAX_SPAN_NAMES = 0xffff;
const nameIds = new Map<string, number>();
const names: string[] = [];

const openName = new Uint16Array(OPEN_SLOTS);
const openT0 = new Float64Array(OPEN_SLOTS);
/** Slots not in use, as a stack: a slot is reused only after its span ends. */
const freeSlots = Uint16Array.from({ length: OPEN_SLOTS }, (_, i) => OPEN_SLOTS - 1 - i);
let freeTop = OPEN_SLOTS;
const slotBusy = new Uint8Array(OPEN_SLOTS);
/** Bumped each time a slot is reused, so a stale token cannot end a later span. */
const slotGen = new Uint32Array(OPEN_SLOTS);
const SLOT_BITS = 8;
const GEN_MASK = 0x3fffff; // tokens stay below 2^30, positive small integers

const spanName = new Uint16Array(SPAN_CAPACITY);
const spanT0 = new Float64Array(SPAN_CAPACITY);
const spanD = new Float64Array(SPAN_CAPACITY);
let spanLen = 0;
let spansDropped = 0;

const hists = new Map<string, Hist>();
const counts = new Map<string, number>();
const gauges = new Map<string, number>();
let pending: ObsRecord[] = [];

const perf = globalThis.performance;
const origin = perf.timeOrigin;

function nameId(name: string): number {
  let id = nameIds.get(name);
  if (id === undefined) {
    if (names.length >= MAX_SPAN_NAMES) {
      let other = nameIds.get('obs.other');
      if (other === undefined) {
        other = names.length;
        names.push('obs.other');
        nameIds.set('obs.other', other);
      }
      return other;
    }
    id = names.length;
    names.push(name);
    nameIds.set(name, id);
  }
  return id;
}

/** Wall-clock milliseconds since the epoch, the same scale on every thread. */
export function nowEpoch(): number {
  return origin + perf.now();
}

function refreshActive(): void {
  active = port !== undefined || local !== undefined;
}

/** Starts this thread's recorder. Call once, first thing in each thread's entry point. */
export function initObs(opts: ObsInitOptions): void {
  thread = opts.thread;
  port = opts.port;
  dev = opts.dev;
  const rawSampleEvery = opts.sampleEvery ?? 60;
  sampleEvery = Number.isFinite(rawSampleEvery) ? Math.max(1, Math.floor(rawSampleEvery)) : 60;
  frameNo = 0;
  sampled = true;
  // stopObs() from inside a deliver callback leaves the outer flush's `finally` to take
  // the depth below zero; start every recorder from a clean depth.
  flushDepth = 0;
  const initNow = perf.now();
  lastHistFlush = Number.isFinite(initNow) ? initNow : 0;
  refreshActive();
  if (timer !== undefined) clearInterval(timer);
  timer = setInterval(flushObs, FLUSH_MS);
  // Node: do not hold the process open for telemetry.
  (timer as { unref?: () => void }).unref?.();
}

/** Main thread only: the hub receives this thread's records directly. */
export function attachLocal(deliver: Deliver | undefined): void {
  local = deliver;
  refreshActive();
}

/** The thread this recorder reports as. */
export function currentThread(): ThreadId {
  return thread;
}

/** Stops the flush timer and clears everything. For tests and teardown. */
export function stopObs(): void {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
  port = undefined;
  local = undefined;
  active = false;
  spanLen = 0;
  spansDropped = 0;
  for (let i = 0; i < OPEN_SLOTS; i++) freeSlots[i] = OPEN_SLOTS - 1 - i;
  freeTop = OPEN_SLOTS;
  slotBusy.fill(0);
  names.length = 0;
  nameIds.clear();
  pending = [];
  flushDepth = 0;
  hists.clear();
  counts.clear();
  gauges.clear();
}

function push(r: ObsRecord): void {
  if (pending.length >= RECORD_CAPACITY) {
    spansDropped++;
    return;
  }
  pending.push(r);
}

/** Sends everything buffered now. Called on a timer, after errors, and on page hide. */
export function flushObs(): void {
  if (!active || flushDepth >= MAX_FLUSH_DEPTH) return;
  flushDepth++;
  try {
    const t = nowEpoch();
    const out = pending;
    pending = [];
    for (let i = 0; i < spanLen; i++) {
      out.push({
        k: 'span',
        n: names[spanName[i] ?? 0] ?? '?',
        th: thread,
        t0: origin + (spanT0[i] ?? 0),
        d: spanD[i] ?? 0,
      });
    }
    spanLen = 0;
    if (spansDropped > 0) {
      counts.set('obs.dropped', (counts.get('obs.dropped') ?? 0) + spansDropped);
      spansDropped = 0;
    }
    for (const [n, v] of counts) out.push({ k: 'count', n, th: thread, t, v });
    counts.clear();
    for (const [n, v] of gauges) out.push({ k: 'count', n, th: thread, t, v });
    gauges.clear();
    const histNow = perf.now();
    if (Number.isFinite(histNow)) {
      if (histNow < lastHistFlush) lastHistFlush = histNow;
      if (histNow - lastHistFlush >= HIST_FLUSH_MS) flushHists(out, t);
    }
    if (out.length > 0) deliver(out);
  } finally {
    flushDepth--;
  }
}

function flushHists(out: ObsRecord[], t: number): void {
  const nowMs = perf.now();
  lastHistFlush = Number.isFinite(nowMs) ? nowMs : lastHistFlush;
  for (const h of hists.values()) {
    if (h.count === 0) continue;
    out.push({ k: 'hist', n: h.name, th: thread, t, ...h.summary() });
    h.reset();
  }
}

/** Summarises histograms now, whatever the interval. For page hide and tests. */
export function flushAll(): void {
  if (!active) return;
  const out: ObsRecord[] = [];
  flushHists(out, nowEpoch());
  pending.push(...out);
  flushObs();
}

function deliver(records: ObsRecord[]): void {
  if (local) {
    try {
      local(records);
    } catch {
      // Telemetry callbacks must never throw back into callers or global error handlers.
    }
  } else if (port) {
    const msg: ObsPortMessage = { v: 1, type: 'obs', records };
    try {
      port.postMessage(msg);
    } catch {
      // Something in a record's data cannot be cloned (a function, a DOM node): strip
      // the data of only the records that fail, and keep the rest as they are.
      const fixed = records.map((r) => {
        if ((r.k !== 'event' && r.k !== 'error') || r.d === undefined) return r;
        try {
          structuredClone(r.d);
          return r;
        } catch {
          return { ...r, d: { uncloneable: true } };
        }
      });
      try {
        port.postMessage({ v: 1, type: 'obs', records: fixed } satisfies ObsPortMessage);
      } catch {
        // Port may be closed or neutered; never throw out of telemetry delivery.
      }
    }
  }
}

function safeToString(v: unknown): string {
  try {
    return String(v);
  } catch {
    return '[unprintable]';
  }
}

/** Turns anything thrown into an error record, scrubbed per docs/design/32. */
export function errorRecord(
  err: unknown,
  data: Record<string, unknown> | undefined,
  th: ThreadId,
  src?: string,
): ObsRecord {
  let msg: string;
  let stack: string | undefined;
  if (err instanceof Error) {
    let errName = 'Error';
    let errMsg = '';
    try {
      errName = typeof err.name === 'string' && err.name ? err.name : 'Error';
    } catch {
      errName = 'Error';
    }
    try {
      errMsg = typeof err.message === 'string' ? err.message : safeToString(err.message);
    } catch {
      errMsg = '[unprintable]';
    }
    msg = `${errName}: ${errMsg}`;
    try {
      stack = typeof err.stack === 'string' ? err.stack : undefined;
    } catch {
      stack = undefined;
    }
  } else if (typeof err === 'string') {
    msg = err;
  } else {
    try {
      msg =
        JSON.stringify(err, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)) ??
        safeToString(err);
    } catch {
      msg = safeToString(err);
    }
  }
  const r: ObsRecord = { k: 'error', th, t: nowEpoch(), msg: scrubText(msg) };
  if (stack) r.stack = scrubStack(stack);
  if (src) r.src = scrubUrl(src);
  if (data) r.d = data;
  return r;
}

const NO_TOKEN = -1;

/** The telemetry API every module uses (08). */
export const obs = {
  /** Marks the start of a frame. Decides whether this frame's spans are kept (1 in `sampleEvery`). */
  frame(): void {
    frameNo++;
    sampled = frameNo % sampleEvery === 0;
  },

  /** Times `fn`. Free when nothing listens or the frame is not sampled. */
  span<T>(name: string, fn: () => T): T {
    if (!active || !sampled) return fn();
    const tok = obs.begin(name);
    try {
      return fn();
    } finally {
      obs.end(tok);
    }
  },

  /** Opens a span without a closure. Pair with `end`. Allocation-free. */
  begin(name: string): number {
    if (!active || !sampled) return NO_TOKEN;
    if (freeTop === 0) {
      spansDropped++;
      return NO_TOKEN;
    }
    const slot = freeSlots[--freeTop] ?? 0;
    const gen = ((slotGen[slot] ?? 0) + 1) & GEN_MASK;
    slotGen[slot] = gen;
    slotBusy[slot] = 1;
    openName[slot] = nameId(typeof name === 'string' ? name : safeToString(name));
    const nowMs = perf.now();
    openT0[slot] = Number.isFinite(nowMs) ? nowMs : 0;
    return (gen << SLOT_BITS) | slot;
  },

  /** Closes the span `begin` returned. Allocation-free. */
  end(token: number): void {
    if (!Number.isInteger(token) || token < 0) return;
    const slot = token & (OPEN_SLOTS - 1);
    if (slotBusy[slot] === 0 || slotGen[slot] !== token >>> SLOT_BITS) return;
    slotBusy[slot] = 0;
    freeSlots[freeTop++] = slot;
    if (spanLen >= SPAN_CAPACITY) {
      spansDropped++;
      return;
    }
    const t0 = openT0[slot] ?? 0;
    const d = perf.now() - t0;
    spanName[spanLen] = openName[slot] ?? 0;
    spanT0[spanLen] = t0;
    spanD[spanLen] = Number.isFinite(d) && d > 0 ? d : 0;
    spanLen++;
  },

  /** A named histogram, created once; keep the returned object and call `add(ms)` per sample. */
  hist(name: string): Hist {
    let h = hists.get(name);
    if (!h) {
      h = new Hist(name);
      hists.set(name, h);
    }
    return h;
  },

  /** Adds `v` to a counter; the sum over each flush interval is sent. */
  count(name: string, v: number): void {
    if (!active || !Number.isFinite(v)) return;
    if (gauges.size > 0) gauges.delete(name);
    const next = (counts.get(name) ?? 0) + v;
    if (!Number.isFinite(next)) return;
    counts.set(name, next);
  },

  /** Sets an instantaneous gauge; only the latest value per flush interval is sent. */
  gauge(name: string, v: number): void {
    if (!active || !Number.isFinite(v)) return;
    if (counts.size > 0) counts.delete(name);
    gauges.set(name, v);
  },

  /** Something notable happened. */
  event(name: string, data?: Record<string, unknown>): void {
    if (!active) {
      // Nobody listens: in development, say it on this thread's console.
      if (dev) console.info(`[obs:${thread}] ${name}`, data ?? '');
      return;
    }
    const r: ObsRecord = { k: 'event', n: name, th: thread, t: nowEpoch() };
    if (data) r.d = data;
    push(r);
  },

  /** Something went wrong. Never sampled; flushed at once. */
  error(err: unknown, data?: Record<string, unknown>): void {
    obs.errorFrom(err, data);
  },

  /** As `error`, with the script URL it came from. Used by the error hooks. */
  errorFrom(err: unknown, data?: Record<string, unknown>, src?: string): void {
    if (!active) {
      // Nobody listens: errors still show locally, always.
      console.error(`[obs:${thread}]`, err, data ?? '');
      return;
    }
    if (pending.length < RECORD_CAPACITY * 2) {
      pending.push(errorRecord(err, data, thread, src));
    } else {
      spansDropped++;
    }
    flushObs();
  },
};

export type Obs = typeof obs;
