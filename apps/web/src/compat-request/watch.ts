// web-compat-request (#4918): waits for the renderer to fail for want of an adapter or a
// device, then (and only then) asks for a compatibility-mode adapter, tells obs what it
// found, and adds one line to the troubleshooting panel when the machine could run the
// simpler kind of WebGPU.
//
//   web.gpu.compat_only  counter, +1 when a compatibility adapter exists that cannot do
//                        full WebGPU: one visitor a compatibility level would rescue.
//   web.gpu.compat       event, once per failed page, next to the `render.fatal` event of
//                        the same session: { category, found, compatOnly, core }
//                        and, when found, coarse vendor group and limits (as JSON).
//
// The share of failures that could be rescued is `web.gpu.compat` events with
// `compatOnly: true` over `render.fatal` events with category `no-adapter` or
// `device-create`. The names are outside the shared metric table on purpose
// (`classifyMetric` gives null): recorded and sent, not drawn by the frame HUD.
import { gpuVendorGroup } from '@arcward/obs';
import {
  classifyRenderFatal,
  needsGpuHelp,
  type RenderFatalCategory,
} from '../gpu-help/classify.ts';
import { browserCompatLevelOffer, type CompatLevelOffer } from './level.ts';
import { type CompatProbeResult, probeCompatibility } from './probe.ts';

/**
 * The help panel's element id (`GPU_HELP_ID` in `gpu-help/panel.ts`; a test holds the two
 * equal). Not imported, so that this small module does not pull the panel and its styles in.
 */
export const COMPAT_PANEL_ID = 'aw-gpu-help';

export const COMPAT_ONLY_METRIC = 'web.gpu.compat_only';
export const COMPAT_EVENT = 'web.gpu.compat';
export const COMPAT_NOTE_TEXT =
  'Your machine can run a simpler kind of WebGPU. We do not support it yet.';
/** The line when the page already ran at the compatibility level and still failed. */
export const COMPAT_LEVEL_FAILED_TEXT =
  'Your machine can run a simpler kind of WebGPU, but the simpler picture did not start either.';
/** Marks the line this adds to the help panel. */
export const COMPAT_NOTE_ATTR = 'data-aw-compat-note';

/** The help panel as this module needs it. */
export interface CompatPanel {
  /** The panel's `data-category`. */
  readonly category: string;
  /** What the browser said, as the panel shows it. */
  readonly reason: string;
  hasNote(): boolean;
  addNote(text: string, attr: string): void;
}

export interface CompatDoc {
  /** The help panel if it is on the page now. */
  panel(): CompatPanel | null;
  /** Calls back whenever the page's top-level elements change. Returns its remover. */
  observe(cb: () => void): () => void;
}

export interface CompatWatchDeps {
  readonly obs: {
    count(name: string, v: number): void;
    event(name: string, data?: Record<string, unknown>): void;
  };
  /** The render worker's channel; undefined when the page never started one. */
  readonly render:
    | { on(type: 'fatal', fn: (m: { reason: string }) => void): () => void }
    | undefined;
  /** Default: the browser's document. */
  readonly doc?: CompatDoc | undefined;
  /** Default: `probeCompatibility` on `navigator.gpu`. */
  readonly probe?: () => Promise<CompatProbeResult>;
  /**
   * Resolves when the renderer has drawn (the app's `firstFrame`). From then on a failure
   * can only arrive as a `fatal` message, so the page is no longer watched for the panel.
   */
  readonly drawn?: Promise<unknown> | undefined;
  /**
   * The compatibility level (#7360). Default: read from the page's own address. With the
   * offer on and the level not yet tried, a compatibility-only adapter restarts the game at
   * the level instead of adding the "not yet" line.
   */
  readonly level?: CompatLevelOffer | undefined;
}

const DETAIL_PREFIX = 'What the browser said: ';

/** `CompatDoc` over a real document. Undefined where there is none. */
export function browserCompatDoc(
  doc: Document | undefined = globalThis.document,
): CompatDoc | undefined {
  if (!doc || typeof doc.getElementById !== 'function' || !doc.body) return undefined;
  return {
    panel() {
      const root = doc.getElementById(COMPAT_PANEL_ID);
      if (!root) return null;
      const detail = root.querySelector('.aw-gh-detail')?.textContent ?? '';
      return {
        category: root.dataset.category ?? '',
        reason: detail.startsWith(DETAIL_PREFIX) ? detail.slice(DETAIL_PREFIX.length) : detail,
        hasNote: () => root.querySelector(`[${COMPAT_NOTE_ATTR}]`) !== null,
        addNote(text, attr) {
          const p = doc.createElement('p');
          p.textContent = text;
          p.setAttribute(attr, '');
          const body = doc.getElementById(`${COMPAT_PANEL_ID}-body`);
          if (body && body.parentNode === root) body.after(p);
          else root.prepend(p);
        },
      };
    },
    observe(cb) {
      if (typeof MutationObserver !== 'function') return () => {};
      const mo = new MutationObserver(() => cb());
      mo.observe(doc.body, { childList: true });
      return () => mo.disconnect();
    },
  };
}

/**
 * Starts watching. Returns a function that stops it (and removes nothing from the panel:
 * the panel is torn down with the page).
 */
export function watchCompat(deps: CompatWatchDeps): () => void {
  const { obs } = deps;
  const doc = deps.doc ?? browserCompatDoc();
  const probe = deps.probe ?? (() => probeCompatibility());
  const level = 'level' in deps ? deps.level : browserCompatLevelOffer();
  let noteText = COMPAT_NOTE_TEXT;
  let stopped = false;
  let asked = false;
  let wantNote = false;
  let stopObserve: (() => void) | undefined;
  const unobserve = () => {
    const run = stopObserve;
    stopObserve = undefined;
    run?.();
  };

  const report = (category: RenderFatalCategory, r: CompatProbeResult) => {
    if (stopped) return;
    const data: Record<string, unknown> = {
      category,
      found: r.found,
      compatOnly: r.compatOnly,
      core: r.core,
    };
    if (r.found) {
      data.vendor = gpuVendorGroup(r.info.vendor);
      data.limits = JSON.stringify(r.limits);
    }
    obs.event(COMPAT_EVENT, data);
    if (!r.compatOnly) {
      unobserve();
      return;
    }
    obs.count(COMPAT_ONLY_METRIC, 1);
    if (level?.offer) {
      if (!level.already) {
        unobserve();
        level.restart();
        return;
      }
      noteText = COMPAT_LEVEL_FAILED_TEXT;
    }
    // The panel is loaded a moment after the failure, and a later failure replaces it, so
    // the page stays watched and the line is added to whichever panel is up.
    wantNote = true;
    stopObserve ??= doc?.observe(look);
    look();
  };

  const onFailure = (category: RenderFatalCategory) => {
    if (stopped || asked || !needsGpuHelp(category)) return;
    asked = true;
    const nothing: CompatProbeResult = {
      found: false,
      compatOnly: false,
      core: false,
      info: {},
      limits: {},
    };
    let pending: Promise<CompatProbeResult>;
    try {
      pending = probe();
    } catch {
      pending = Promise.resolve(nothing);
    }
    void pending.then(
      (r) => report(category, r),
      () => report(category, nothing),
    );
  };

  // Flags apply after boot, so the failure may have been reported before this listens.
  // The help panel is the record of it: read the failure from the panel when it is, or
  // comes, on the page.
  function look(): void {
    if (stopped) return;
    const panel = doc?.panel();
    if (!panel) return;
    if (!asked) {
      const category = classifyRenderFatal(panel.reason);
      onFailure(needsGpuHelp(category) ? category : asCategory(panel.category));
    }
    if (wantNote && !panel.hasNote()) panel.addNote(noteText, COMPAT_NOTE_ATTR);
  }

  const off = deps.render?.on('fatal', (m) => {
    const reason = typeof m?.reason === 'string' ? m.reason : '';
    onFailure(classifyRenderFatal(reason));
  });
  stopObserve = doc?.observe(look);
  look();
  void deps.drawn?.then(
    () => {
      if (!asked) unobserve();
    },
    () => {},
  );

  return () => {
    if (stopped) return;
    stopped = true;
    off?.();
    unobserve();
  };
}

function asCategory(value: string): RenderFatalCategory {
  return value === 'no-adapter' || value === 'device-create' || value === 'device-lost'
    ? value
    : 'other';
}
