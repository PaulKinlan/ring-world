// Expedition traces (#5986): lazy wiring on shared `/w/` worlds only. Polls the region the
// player stands in (and border neighbours, and the followed trace's own region) every 45 s and
// on region change, raises the subtle cue, runs the follow state machine, and hosts the author
// panel. On `/r/` private worlds it does nothing at all: no requests, no DOM, no storage reads.
import type { RingPos } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { SIGNAL_CAIRNS_EVENT } from '@arcward/ui';
import type { App, AppRingUpdate } from '../../app.ts';
import {
  isSharedWorldPathname,
  isValidSharedWorldPos,
  neighborRegionCoords,
  regionCoordForPos,
  regionKey,
  type SharedWorldRegionCoord,
} from '../types.ts';
import { mountTraceAuthor, traceErrorText } from './author.ts';
import { createTraceClient, type TraceClient, type TraceStorage } from './client.ts';
import { mountTraceCue, pickTraceCue } from './cue.ts';
import {
  activeFollow,
  advanceFollow,
  discoverTrace,
  dismissTrace,
  followTarget,
  followTrace,
  inspectTrace,
  loadFollowBook,
  reconcileFollow,
  saveFollowBook,
  stopFollowing,
  type TraceFollowBook,
} from './follow.ts';
import { buildTraceDraft, type TraceCairnCandidate, type TraceRecord } from './model.ts';
import { describeFollowStep, mountTracePanel } from './panel.ts';
import { makeButton } from './style.ts';

/** Region poll interval; never below 30 s. */
const TRACE_POLL_MS = 45_000;
const MIN_POLL_MS = 30_000;
const TICK_MS = 1_000;
const MAX_OWN_CAIRNS = 64;

type TraceApp = Pick<App, 'spec' | 'address' | 'readLiveView'> &
  Partial<Pick<App, 'readCurrentView' | 'onRingChange'>>;

interface AttachSharedTracesOptions {
  readonly pathname?: string;
  /** Overrides pathname detection when the caller already knows the world is shared. */
  readonly shared?: boolean;
  readonly doc?: Document | null;
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  readonly storage?: TraceStorage | null;
  readonly fetchFn?: typeof fetch | null;
  readonly origin?: string;
  readonly now?: () => number;
  readonly pollMs?: number;
  /** Shared-world author ids that are this player, besides the local `'local'` tag. */
  readonly selfAuthorIds?: readonly string[];
}

export interface SharedTracesController {
  readonly active: boolean;
  client(): TraceClient | null;
  book(): TraceFollowBook | null;
  /** Runs one position tick (cue + follow); normally on a 1 s timer. */
  tick(): void;
  /** Fetches the current regions now; normally on the poll timer and on region change. */
  poll(): Promise<void>;
  openAuthor(): void;
  stop(): void;
}

function resolvePathname(explicit: string | undefined): string {
  if (typeof explicit === 'string') return explicit;
  try {
    return globalThis.location?.pathname ?? '/';
  } catch {
    return '/';
  }
}

function resolveStorage(opt: TraceStorage | null | undefined): TraceStorage | null {
  if (opt !== undefined) return opt;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readPos(app: TraceApp): RingPos | null {
  try {
    const live = app.readLiveView?.();
    if (live?.pos) return live.pos;
  } catch {
    // Fall back to the last known view.
  }
  try {
    return app.readCurrentView?.()?.pos ?? null;
  } catch {
    return null;
  }
}

function readYaw(app: TraceApp): number | null {
  try {
    const yaw = app.readLiveView?.()?.look?.[0];
    return typeof yaw === 'number' && Number.isFinite(yaw) ? yaw : null;
  } catch {
    return null;
  }
}

function safeRingKey(spec: TraceApp['spec']): string {
  try {
    return spec ? computeRingKey(spec) : '';
  } catch {
    return '';
  }
}

function parseCairnItems(detail: unknown): TraceCairnCandidate[] {
  if (!detail || typeof detail !== 'object') return [];
  const cairns = (detail as { cairns?: unknown }).cairns;
  if (!Array.isArray(cairns)) return [];
  const out: TraceCairnCandidate[] = [];
  for (const c of cairns.slice(0, MAX_OWN_CAIRNS)) {
    if (!c || typeof c !== 'object') continue;
    const { id, kind, pos, author } = c as Record<string, unknown>;
    if (typeof id !== 'string' || typeof author !== 'string') continue;
    if (kind !== 'trail' && kind !== 'beacon') continue;
    if (!isValidSharedWorldPos(pos)) continue;
    out.push({ id, kind, pos, author });
  }
  return out;
}

const INERT: SharedTracesController = {
  active: false,
  client: () => null,
  book: () => null,
  tick() {},
  poll: async () => {},
  openAuthor() {},
  stop() {},
};

export function attachSharedTraces(
  app: TraceApp,
  opts: AttachSharedTracesOptions = {},
): SharedTracesController {
  const shared = opts.shared ?? isSharedWorldPathname(resolvePathname(opts.pathname));
  if (!app?.spec || !shared) return INERT;
  const doc = opts.doc !== undefined ? opts.doc : (globalThis.document ?? null);
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const storage = resolveStorage(opts.storage);
  const now = opts.now ?? Date.now;
  const pollMs = Math.max(MIN_POLL_MS, opts.pollMs ?? TRACE_POLL_MS);
  const selfIds = new Set(['local', ...(opts.selfAuthorIds ?? [])]);
  const isMine = (author: string): boolean => selfIds.has(author);

  let stopped = false;
  let ringKey = '';
  let ringName = '';
  let circ = 0;
  let client: TraceClient | null = null;
  let book: TraceFollowBook | null = null;
  let lastRegion = '';
  let polling = false;
  const ownCairns = new Map<string, TraceCairnCandidate>();

  const setBook = (next: TraceFollowBook): void => {
    if (next === book) return;
    book = next;
    saveFollowBook(storage, next);
  };
  const traces = (): TraceRecord[] => client?.cachedTraces() ?? [];
  const findTrace = (id: string): TraceRecord | undefined => traces().find((t) => t.traceId === id);
  const ownList = (): TraceCairnCandidate[] => [...ownCairns.values()];

  const panel = doc
    ? mountTracePanel(doc, {
        onFollow(id) {
          const t = findTrace(id);
          if (!t || !book) return;
          setBook(followTrace(book, t, now()));
          renderFollow();
        },
        onStop(id) {
          const t = findTrace(id) ?? activeTraceRef();
          if (t && book) setBook(stopFollowing(book, t, now()));
          panel?.close();
          refreshLauncher();
        },
        onDismiss(id) {
          const t = findTrace(id);
          if (t && book) setBook(dismissTrace(book, t, now()));
          panel?.close();
        },
        onHide(id) {
          const t = findTrace(id);
          if (t && book) setBook(dismissTrace(book, t, now()));
          client?.hide(id);
          panel?.close();
        },
        onReport(id, reason) {
          const t = findTrace(id);
          void client?.report(id, reason).then((r) => {
            if (stopped) return;
            if (!r.ok) {
              panel?.say(`Report not sent. ${traceErrorText(r.code ?? '')}`);
              return;
            }
            if (t && book) setBook(dismissTrace(book, t, now()));
            panel?.close();
          });
        },
        onRemove(id) {
          void removeTrace(id);
        },
        onClose() {
          panel?.close();
          refreshLauncher();
        },
      })
    : null;

  const cue = doc
    ? mountTraceCue(doc, {
        onInspect(id) {
          const t = findTrace(id);
          if (!t || !book) return;
          setBook(inspectTrace(book, t, now()));
          cue?.show(null);
          panel?.show({ kind: 'inspect', trace: t, nowMs: now() });
        },
        onDismiss(id) {
          const t = findTrace(id);
          if (t && book) setBook(dismissTrace(book, t, now()));
          cue?.show(null);
        },
      })
    : null;

  const authorState = () => ({
    cairns: ownList(),
    outbox: client?.outbox() ?? [],
    myTraces: traces().filter((t) => t.mine),
    circumferenceM: circ,
    nowMs: now(),
  });

  const author = doc
    ? mountTraceAuthor(doc, {
        readPos: () => readPos(app),
        buildDraft: (markerIds, objective) =>
          buildTraceDraft({
            ringKey,
            ringName,
            circumferenceM: circ,
            cairns: ownList(),
            isMine,
            markerIds,
            objective,
          }),
        onPublish(draft) {
          author?.say('Sending your trace…');
          void client?.publish(draft).then((r) => {
            if (stopped) return;
            if (r.state === 'saved') author?.say('Shared. Others can find it for 30 days.');
            else if (r.state === 'pending')
              author?.say(`Not shared yet. ${traceErrorText(r.code)}`);
            else author?.say(`Not shared. ${traceErrorText(r.code)}`);
            author?.update(authorState());
            refreshLauncher();
          });
        },
        onRemove(id) {
          void removeTrace(id);
        },
        onRetry() {
          void client?.retryPending().then(() => author?.update(authorState()));
        },
        onClearEntry(id) {
          client?.clearOutboxEntry(id);
        },
        onClose() {
          author?.close();
        },
      })
    : null;

  const launcher = doc ? makeButton(doc, 'Leave a trace', 'traces-launch') : null;
  if (launcher && doc) {
    launcher.className = 'aw-traces-launch';
    launcher.hidden = true;
    launcher.addEventListener('click', () => {
      if (book && activeFollow(book)) renderFollow();
      else author?.open(authorState());
    });
    doc.body.append(launcher);
  }

  function activeTraceRef(): TraceRecord | undefined {
    const entry = book ? activeFollow(book) : undefined;
    return entry ? findTrace(entry.traceId) : undefined;
  }

  function refreshLauncher(): void {
    if (!launcher) return;
    const following = book ? activeFollow(book) !== undefined : false;
    const relevant =
      following ||
      ownCairns.size >= 2 ||
      (client?.outbox().length ?? 0) > 0 ||
      traces().some((t) => t.mine);
    launcher.textContent = following ? 'Following a trace' : 'Leave a trace';
    launcher.hidden = !relevant;
  }

  function renderFollow(): void {
    const t = activeTraceRef();
    const entry = book ? activeFollow(book) : undefined;
    if (!t || !entry || !panel) return;
    const target = followTarget(entry, t);
    const step = describeFollowStep(t, target, readPos(app), readYaw(app), circ);
    panel.show({ kind: 'following', trace: t, target, step });
    refreshLauncher();
  }

  async function removeTrace(id: string): Promise<void> {
    const r = await client?.remove(id);
    if (stopped || !r) return;
    const msg = r.ok ? 'Trace removed.' : `Not removed. ${traceErrorText(r.code ?? '')}`;
    author?.say(msg);
    panel?.say(msg);
    if (r.ok && panel?.isOpen()) panel.close();
    author?.update(authorState());
    refreshLauncher();
  }

  const regionsToPoll = (): SharedWorldRegionCoord[] => {
    const pos = readPos(app);
    const list = pos ? neighborRegionCoords(pos, circ) : [];
    const t = activeTraceRef();
    const entry = book ? activeFollow(book) : undefined;
    const extra = t ?? entry;
    if (extra && !list.some((c) => c.rs === extra.rs && c.ru === extra.ru)) {
      list.push({ rs: extra.rs, ru: extra.ru });
    }
    return list;
  };

  const poll = async (): Promise<void> => {
    if (stopped || !client || polling) return;
    if (doc && doc.visibilityState === 'hidden') return;
    polling = true;
    const pos = readPos(app);
    if (pos) lastRegion = regionKey(regionCoordForPos(pos, circ));
    try {
      for (const coord of regionsToPoll()) {
        const snap = await client.listRegion(coord);
        if (stopped || !snap || !book) continue;
        const r = reconcileFollow(book, snap, now());
        setBook(r.book);
        if (r.event === 'ended') {
          panel?.show({ kind: 'ended' });
          panel?.say('This trace is no longer shared.');
        }
      }
    } finally {
      polling = false;
    }
    tick();
    author?.update(authorState());
  };

  function tick(): void {
    if (stopped || !client || !book) return;
    const pos = readPos(app);
    if (pos) {
      const rk = regionKey(regionCoordForPos(pos, circ));
      if (rk !== lastRegion) {
        lastRegion = rk;
        void poll();
      }
    }
    const t = activeTraceRef();
    if (t && pos) {
      const r = advanceFollow(book, t, pos, circ, now());
      setBook(r.book);
      if (r.event === 'complete') {
        panel?.show({ kind: 'complete', trace: t });
        panel?.say('Trace complete.');
      } else if (r.event === 'marker' || r.event === 'objective') {
        if (panel?.isOpen()) renderFollow();
        panel?.say(
          r.event === 'objective'
            ? 'Last cairn reached. Head for the destination.'
            : 'Cairn reached.',
        );
      } else if (panel?.isOpen()) {
        const entry = activeFollow(book);
        if (entry)
          panel.updateStep(describeFollowStep(t, followTarget(entry, t), pos, readYaw(app), circ));
      }
    }
    const choice = activeFollow(book) ? null : pickTraceCue(traces(), book, pos, circ, now());
    if (choice) setBook(discoverTrace(book, choice.trace, now()));
    cue?.show(panel?.isOpen() ? null : choice);
    refreshLauncher();
  }

  // The cairn panel lists every cairn within its (20 km) range each time it updates, far more
  // than a trace can span, so each update replaces the set of own cairns (removals drop out).
  const onCairns = (e: Event): void => {
    const detail = (e as CustomEvent<unknown>).detail;
    if ((detail as { active?: unknown } | null)?.active !== true) return;
    ownCairns.clear();
    for (const c of parseCairnItems(detail)) {
      if (isMine(c.author)) ownCairns.set(c.id, c);
    }
  };

  const setupRing = (spec: TraceApp['spec'], ring: string | undefined): void => {
    client?.dispose();
    ringKey = safeRingKey(spec);
    ringName = ring ?? '';
    circ = spec?.circumferenceM ?? 0;
    lastRegion = '';
    ownCairns.clear();
    client = createTraceClient({
      ringKey,
      sharedMode: true,
      fetchFn: opts.fetchFn,
      storage,
      now,
      onChange: () => refreshLauncher(),
      ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
    });
    book = loadFollowBook(storage, ringKey);
    panel?.close();
    author?.close();
    cue?.show(null);
    void client.retryPending();
  };

  setupRing(app.spec, app.address?.ring);
  doc?.addEventListener(SIGNAL_CAIRNS_EVENT, onCairns);
  const onOnline = (): void => {
    void client?.retryPending().then(() => poll());
  };
  win?.addEventListener('online', onOnline);
  const tickTimer = setInterval(tick, TICK_MS);
  const pollTimer = setInterval(() => void poll(), pollMs);
  let unsubRing: (() => void) | undefined;
  try {
    unsubRing = app.onRingChange?.((next: AppRingUpdate) => {
      if (stopped) return;
      const stillShared =
        next?.address?.shared === true || isSharedWorldPathname(resolvePathname(opts.pathname));
      if (!stillShared) {
        client?.dispose();
        client = null;
        book = null;
        panel?.close();
        author?.close();
        cue?.show(null);
        refreshLauncher();
        return;
      }
      setupRing(next.spec, next.address?.ring);
    });
  } catch {
    unsubRing = undefined;
  }

  return {
    active: true,
    client: () => client,
    book: () => book,
    tick,
    poll,
    openAuthor: () => author?.open(authorState()),
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(tickTimer);
      clearInterval(pollTimer);
      try {
        unsubRing?.();
      } catch {
        // Isolate teardown errors.
      }
      doc?.removeEventListener(SIGNAL_CAIRNS_EVENT, onCairns);
      win?.removeEventListener('online', onOnline);
      client?.dispose();
      client = null;
      panel?.remove();
      author?.remove();
      cue?.remove();
      launcher?.remove();
    },
  };
}
