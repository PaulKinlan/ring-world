// Lazy runtime for `?flags=next-overlook` (#296): computes spatially separated open vistas
// on first request (time-sliced on main with zero startup latency penalty) and lets the
// player hop between them via `G` or a compact accessible floating button.
import {
  deltaPosS,
  floorMod,
  fromAbsS,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { EYE_HEIGHT_M } from '@arcward/sim';
import { baseHeightAt, groundFor, ringContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  type CollectOverlooksOptions,
  collectOverlooksSteps,
  DEFAULT_OVERLOOK_COUNT,
  DEFAULT_OVERLOOK_SEPARATION_M,
  type StartView,
  yieldToPage,
} from '../integration/start-view-search.ts';

const SLICE_MS = 4;
const DEFAULT_MIN_HOP_M = 50;
const CYLINDER_MAX_ALT_FRAC = 0.85;

/** Conservative seam margin (fraction of one Option B pair) around glass window bays. */
export const OVERLOOK_OPTION_B_SEAM_MARGIN = 0.04;

/** Style tag ID for the ref-counted `?flags=next-overlook` stylesheet. */
export const OVERLOOK_HUD_STYLE_ID = 'aw-overlook-styles';

/** Ref-counted WCAG 2.2 AA stylesheet for `?flags=next-overlook` (zero `!important`). */
export const OVERLOOK_HUD_CSS = `
button.aw-overlook-btn {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: var(--aw-z-hud-pill, 15);
  box-sizing: border-box;
  max-width: calc(100dvw - 24px);
  min-height: 36px;
  padding: 8px 12px;
  border-radius: 999px;
  border: 1px solid rgba(248, 250, 252, 0.32);
  background: rgba(15, 23, 42, 0.88);
  color: #f8fafc;
  font: 500 13px/1.2 system-ui, -apple-system, sans-serif;
  cursor: pointer;
  backdrop-filter: blur(6px);
  pointer-events: auto;
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) > button.aw-overlook-btn {
  bottom: 116px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) > button.aw-overlook-btn {
  bottom: 148px;
}
:where(body:has(.aw-toast.aw-show)) > button.aw-overlook-btn {
  bottom: 168px;
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty)):has(.aw-toast.aw-show)) > button.aw-overlook-btn {
  bottom: 196px;
}
.aw-area button.aw-overlook-btn {
  position: static;
  right: auto;
  bottom: auto;
  z-index: auto;
  flex: 0 0 auto;
  align-self: flex-end;
}
button.aw-overlook-btn:hover:not(:disabled) {
  background: rgba(30, 41, 59, 0.94);
  border-color: rgba(186, 230, 253, 0.72);
}
button.aw-overlook-btn:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
button.aw-overlook-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}
html.aw-clean button.aw-overlook-btn,
body.aw-clean button.aw-overlook-btn,
.aw-clean button.aw-overlook-btn,
body:has(.aw-ui.aw-clean) button.aw-overlook-btn {
  display: none;
}
@media (max-width: 600px) {
  button.aw-overlook-btn {
    right: 12px;
    max-width: calc(100dvw - 24px);
    min-height: 36px;
    padding: 8px 10px;
  }
  .aw-area button.aw-overlook-btn {
    position: static;
    right: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  button.aw-overlook-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  button.aw-overlook-btn,
  button.aw-overlook-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    backdrop-filter: none;
  }
  button.aw-overlook-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  button.aw-overlook-btn:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
}
`;

const overlookStyleRefCounts = new WeakMap<Document, number>();

function retainOverlookStyle(doc: Document | undefined): boolean {
  if (
    !doc ||
    typeof doc.getElementById !== 'function' ||
    !doc.head ||
    typeof doc.head.append !== 'function' ||
    typeof doc.createElement !== 'function'
  ) {
    return false;
  }
  const prev = overlookStyleRefCounts.get(doc) ?? 0;
  overlookStyleRefCounts.set(doc, prev + 1);
  if (!doc.getElementById(OVERLOOK_HUD_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = OVERLOOK_HUD_STYLE_ID;
    style.textContent = OVERLOOK_HUD_CSS;
    doc.head.append(style);
  }
  return true;
}

function releaseOverlookStyle(doc: Document | undefined): void {
  if (!doc) return;
  const prev = overlookStyleRefCounts.get(doc) ?? 0;
  if (prev <= 1) {
    overlookStyleRefCounts.delete(doc);
    try {
      doc.getElementById?.(OVERLOOK_HUD_STYLE_ID)?.remove();
    } catch {
      // Ignore teardown errors on minimal stub documents.
    }
  } else {
    overlookStyleRefCounts.set(doc, prev - 1);
  }
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, odd `bands: 3`, or
 * omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1`),
 * returning `0` on open rings (`ends !== 'caps'`) and explicit Option A (`bands < 2`).
 */
export function resolveOverlookOptionBPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

function mulModFinite(a: number, b: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  let x = a % m;
  const y = b % m;
  const direct = x * y;
  if (Number.isFinite(direct)) {
    const r = direct % m;
    return r === 0 ? 0 : r;
  }
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapOverlookAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const tsPart = mulModFinite(ts0 % circumferenceM, tileMod, circumferenceM);
  const sPart = s % circumferenceM;
  const w = floorMod(tsPart + sPart, circumferenceM);
  return !Number.isFinite(w) || w === 0 ? 0 : w;
}

function safeOverlookDeltaS(a: RingPos, b: RingPos, circ: number): number {
  try {
    const ds = deltaPosS(a, b, circ);
    if (Number.isFinite(ds)) return ds;
  } catch {
    // Fall back to overflow-safe modular difference.
  }
  if (!Number.isFinite(circ) || circ <= 0) return Number.NaN;
  const sa = wrapOverlookAbsS(a, circ);
  const sb = wrapOverlookAbsS(b, circ);
  let d = floorMod(sb - sa, circ);
  if (d > circ * 0.5) d -= circ;
  return d === 0 ? 0 : d;
}

/** True when `pos` lies inside an O'Neill Option B glass window strip or seam margin. */
export function isOverlookPosInOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  margin = OVERLOOK_OPTION_B_SEAM_MARGIN,
): boolean {
  const pairs = resolveOverlookOptionBPairs(spec);
  if (
    pairs <= 0 ||
    !spec ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const safeMargin = Number.isFinite(margin) ? Math.max(0, Math.min(0.2, margin)) : 0;
  const sAbs = wrapOverlookAbsS(pos, spec.circumferenceM);
  const phase = floorMod((sAbs / spec.circumferenceM) * pairs, 1);
  return phase >= 0.5 - safeMargin || phase < safeMargin;
}

/**
 * Ensures an overlook teleport target never lands on an O'Neill Option B recessed glass bay
 * (snapping onto the nearest Land Strip interior center) and stays inside ring width & `0.85 * R`.
 */
export function snapOverlookPosToLandStrip(
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM' | 'radiusM' | 'ends' | 'bands' | 'generator'>,
  pos: RingPos,
): RingPos {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const safePos =
    pos && typeof pos === 'object' && !Array.isArray(pos) ? pos : { ts0: 0, s: 0, u: 0, h: 0 };
  const C =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 0;
  const halfW = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM * 0.5 : 0;
  const rawU = Number.isFinite(safePos.u) ? safePos.u : 0;
  const safeU = halfW > 1 ? Math.max(-(halfW - 1), Math.min(halfW - 1, rawU)) : rawU;
  const cleanU = safeU === 0 ? 0 : safeU;
  let safeH = Number.isFinite(safePos.h) ? safePos.h : 0;
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxGroundH = Math.max(0, spec.radiusM * CYLINDER_MAX_ALT_FRAC - EYE_HEIGHT_M);
    if (safeH > maxGroundH) safeH = maxGroundH;
  }
  const cleanH = safeH === 0 ? 0 : safeH;

  const pairs = resolveOverlookOptionBPairs(spec);
  if (pairs <= 0 || C <= 0 || !isOverlookPosInOptionBWindow(spec, safePos)) {
    const cleanTs0 = Number.isFinite(safePos.ts0) && safePos.ts0 !== 0 ? safePos.ts0 : 0;
    const cleanS = Number.isFinite(safePos.s) && safePos.s !== 0 ? safePos.s : 0;
    return { ts0: cleanTs0, s: cleanS, u: cleanU, h: cleanH };
  }
  const sAbs = wrapOverlookAbsS(safePos, C);
  const scaled = (sAbs / C) * pairs;
  const pairIdx = Math.floor(scaled) % pairs;
  const phase = scaled - Math.floor(scaled);
  const targetPair = phase > 0.75 ? (pairIdx + 1) % pairs : pairIdx;
  const safeS = floorMod(((targetPair + 0.25) / pairs) * C, C);
  return fromAbsS(safeS, C, cleanU, cleanH);
}

export interface AttachNextOverlookOptions extends CollectOverlooksOptions {
  /** Override minimum distance from the current pose used when choosing the next hop. */
  minHopM?: number;
  /** Optional custom async collector (used by unit tests to inject deterministic vistas). */
  collect?: (
    spec: RingSpec,
    from: RingPos,
    opts: CollectOverlooksOptions,
    signal: AbortSignal,
  ) => Promise<readonly StartView[]>;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Picks the next overlook index in round-robin order, skipping the spot the player is
 * already standing near (`< minHopM`) whenever another overlook is farther away.
 */
export function pickNextOverlookIndex(
  overlooks: readonly StartView[],
  currentPos: RingPos | null | undefined,
  currentIndex: number,
  circumferenceM: number,
  minHopM = DEFAULT_MIN_HOP_M,
): number {
  if (!Array.isArray(overlooks)) return -1;
  const n = overlooks.length;
  if (n === 0) return -1;
  if (n === 1) return 0;
  const start =
    Number.isFinite(currentIndex) && currentIndex >= 0 ? (Math.floor(currentIndex) + 1) % n : 0;
  if (
    !isFinitePos(currentPos) ||
    !Number.isFinite(minHopM) ||
    !(minHopM > 0) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return start;
  }
  for (let offset = 0; offset < n; offset++) {
    const idx = (start + offset) % n;
    const candidate = overlooks[idx];
    if (!candidate || !isFinitePos(candidate.pos)) continue;
    const ds = safeOverlookDeltaS(currentPos, candidate.pos, circumferenceM);
    const du = currentPos.u - candidate.pos.u;
    if (Number.isFinite(ds) && Number.isFinite(du) && Math.hypot(ds, du) >= minHopM) return idx;
  }
  return start;
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    type?: string;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const ce = el.getAttribute?.('contenteditable')?.toLowerCase();
  if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  const role = el.getAttribute?.('role')?.toLowerCase();
  if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return (
      type !== 'button' &&
      type !== 'submit' &&
      type !== 'reset' &&
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'range' &&
      type !== 'file' &&
      type !== 'color' &&
      type !== 'image'
    );
  }
  return false;
}

/**
 * Guards `N` / `G` so already-prevented/IME-composing events, repeat/modified shortcuts, editable
 * targets (including Shadow DOM `composedPath()` and `activeElement`), open modals, and Clean View
 * never hop. `N` is a collision-free shortcut when `?flags=craft` owns `G`.
 */
export function shouldIgnoreOverlookHotkey(
  ev: Pick<
    KeyboardEvent,
    'key' | 'defaultPrevented' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'
  > & {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
    readonly composedPath?: () => EventTarget[];
  },
  doc:
    | (Pick<Document, 'querySelector'> & {
        readonly activeElement?: Element | null;
        readonly documentElement?: { readonly classList?: { contains(token: string): boolean } };
        readonly body?: { readonly classList?: { contains(token: string): boolean } } | null;
      })
    | undefined,
): boolean {
  if (
    !ev ||
    ev.defaultPrevented ||
    ev.repeat ||
    ev.isComposing ||
    ev.keyCode === 229 ||
    ev.ctrlKey ||
    ev.metaKey ||
    ev.altKey ||
    ev.shiftKey
  ) {
    return true;
  }
  if (ev.key !== 'g' && ev.key !== 'G' && ev.key !== 'n' && ev.key !== 'N') return true;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableTarget(node)) return true;
        }
      }
    } catch {
      // Ignore synthetic event composedPath throws.
    }
  }
  if (isEditableTarget(ev.target) || isEditableTarget(doc?.activeElement ?? null)) {
    return true;
  }
  if (doc && typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('dialog[open]') ||
        doc.querySelector('[aria-modal="true"]:not([hidden])')
      ) {
        return true;
      }
      if (doc.querySelector('.aw-ui.aw-clean') || doc.querySelector('.aw-clean')) return true;
    } catch {
      // Ignore querySelector failures on minimal stub documents.
    }
  }
  if (doc?.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc?.body?.classList?.contains('aw-clean')) return true;
  return false;
}

async function collectOverlooksSliced(
  spec: RingSpec,
  from: RingPos,
  opts: CollectOverlooksOptions,
  signal: AbortSignal,
): Promise<StartView[]> {
  let sliceStart = performance.now();
  const ctx = ringContext(spec);
  if (signal.aborted) return [];
  if (performance.now() - sliceStart >= SLICE_MS) {
    await yieldToPage();
    if (signal.aborted) return [];
    sliceStart = performance.now();
  }
  const it = collectOverlooksSteps(
    spec,
    groundFor(ctx),
    from,
    ctx.waterLevelM,
    (ts0, s, u) => baseHeightAt(ctx, ts0, s, u),
    opts,
  );
  for (;;) {
    const step = it.next();
    if (step.done) return step.value;
    if (signal.aborted) return [];
    if (performance.now() - sliceStart >= SLICE_MS) {
      await yieldToPage();
      if (signal.aborted) return [];
      sliceStart = performance.now();
    }
  }
}

/** Attaches the `?flags=next-overlook` `G` shortcut and floating button once `app.started` resolves. */
export function attachNextOverlook(app: App, opts: AttachNextOverlookOptions = {}): () => void {
  const safeOpts: AttachNextOverlookOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const collectOpts: CollectOverlooksOptions = {
    count: safeOpts.count ?? DEFAULT_OVERLOOK_COUNT,
    minSeparationM: safeOpts.minSeparationM ?? DEFAULT_OVERLOOK_SEPARATION_M,
    ...(safeOpts.maxSquares !== undefined ? { maxSquares: safeOpts.maxSquares } : {}),
  };
  const minHopM =
    safeOpts.minHopM !== undefined && Number.isFinite(safeOpts.minHopM)
      ? Math.max(0, safeOpts.minHopM)
      : DEFAULT_MIN_HOP_M;
  const collectFn =
    typeof safeOpts.collect === 'function' ? safeOpts.collect : collectOverlooksSliced;

  let disposed = false;
  let busy = false;
  let cachedSpec: RingSpec | undefined;
  let overlooks: readonly StartView[] | null = null;
  let currentIndex = -1;
  let abortController: AbortController | null = null;
  let button: HTMLButtonElement | null = null;
  let styleDoc: Document | undefined;
  let shellObserver: MutationObserver | null = null;
  let offRing: (() => void) | undefined;

  const setLabel = (text: string, disabled: boolean) => {
    if (!button) return;
    button.textContent = text;
    button.disabled = disabled;
    button.setAttribute('aria-busy', disabled ? 'true' : 'false');
  };

  const hop = async () => {
    if (disposed || busy) return;
    const spec = app.spec;
    const sim = app.sim;
    if (
      !spec ||
      !sim ||
      !Number.isFinite(spec.radiusM) ||
      spec.radiusM <= 0 ||
      !Number.isFinite(spec.widthM) ||
      spec.widthM <= 0 ||
      !Number.isFinite(spec.circumferenceM) ||
      spec.circumferenceM <= 0
    ) {
      return;
    }

    if (cachedSpec !== spec) {
      cachedSpec = spec;
      overlooks = null;
      currentIndex = -1;
    }

    let rawLivePos: RingPos | null = null;
    try {
      rawLivePos = app.readLiveView?.()?.pos ?? null;
    } catch {
      rawLivePos = null;
    }
    const livePos = isFinitePos(rawLivePos) ? rawLivePos : null;
    if (!overlooks) {
      busy = true;
      const ac = new AbortController();
      abortController = ac;
      const signal = ac.signal;
      setLabel('Searching vistas…', true);
      try {
        const anchor = livePos ?? fromAbsS(0, spec.circumferenceM, 0, 0);
        const found = await collectFn(spec, anchor, collectOpts, signal);
        if (disposed) return;
        if (signal.aborted || app.spec !== spec) {
          if (abortController === ac) setLabel('Next overlook (G)', false);
          return;
        }
        overlooks = Array.isArray(found) ? found.filter((v) => v && isFinitePos(v.pos)) : [];
      } catch {
        if (!disposed && !signal.aborted && abortController === ac) {
          setLabel('Next overlook (G)', false);
        }
        return;
      } finally {
        if (abortController === ac) {
          busy = false;
          abortController = null;
        }
      }
    }

    if (disposed || app.spec !== spec || !app.sim) return;
    if (!overlooks || overlooks.length === 0) {
      setLabel('No overlooks found', false);
      return;
    }

    let curRawPos: RingPos | null = null;
    try {
      curRawPos = app.readLiveView?.()?.pos ?? null;
    } catch {
      curRawPos = null;
    }
    const nextIdx = pickNextOverlookIndex(
      overlooks,
      isFinitePos(curRawPos) ? curRawPos : livePos,
      currentIndex,
      spec.circumferenceM,
      minHopM,
    );
    const target = overlooks[nextIdx];
    if (!target || !isFinitePos(target.pos)) return;
    const yaw = Array.isArray(target.look) && Number.isFinite(target.look[0]) ? target.look[0] : 0;
    const pitch =
      Array.isArray(target.look) && Number.isFinite(target.look[1]) ? target.look[1] : 0;
    const horizonDeg = Number.isFinite(target.horizonRad) ? (target.horizonRad * 180) / Math.PI : 0;
    const safeTargetPos = snapOverlookPosToLandStrip(spec, target.pos);
    currentIndex = nextIdx;
    try {
      app.sim.send({ v: 1, type: 'setMode', mode: 'walk' });
      app.sim.send({
        v: 1,
        type: 'teleport',
        pos: { ...safeTargetPos, h: safeTargetPos.h + EYE_HEIGHT_M },
        look: [yaw, pitch],
      });
    } catch {
      // Ignore sim send throws during teardown/worker restart.
    }
    try {
      obs.event('overlook.hop', {
        index: nextIdx,
        count: overlooks.length,
        horizonDeg,
      });
    } catch {
      // Ignore telemetry sink errors.
    }
    setLabel(`Next overlook ${nextIdx + 1}/${overlooks.length} (G)`, false);
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (disposed) return;
    const doc = typeof document !== 'undefined' ? document : undefined;
    if (shouldIgnoreOverlookHotkey(ev, doc)) return;
    ev.preventDefault();
    void hop();
  };

  void Promise.resolve(app?.started).then(
    (ok) => {
      if (!ok || disposed || typeof document === 'undefined') return;
      if (retainOverlookStyle(document)) {
        styleDoc = document;
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-overlook-btn';
      btn.dataset.flag = 'next-overlook';
      btn.textContent = 'Next overlook (G)';
      btn.setAttribute('aria-keyshortcuts', 'n g');
      btn.setAttribute('aria-label', 'Jump to next scenic overlook (shortcuts N or G)');
      btn.addEventListener('click', () => {
        if (disposed) return;
        void hop();
      });

      const mountInBottomRight = (): boolean => {
        const area =
          typeof document.querySelector === 'function'
            ? document.querySelector<HTMLElement>('.aw-area.aw-bottom-right')
            : null;
        if (!area) return false;
        const privacy = area.querySelector('[data-panel="telemetry-notice"]');
        if (privacy) {
          area.insertBefore(btn, privacy);
        } else if (btn.parentElement !== area) {
          area.append(btn);
        }
        shellObserver?.disconnect();
        shellObserver = null;
        return true;
      };

      if (!mountInBottomRight()) {
        document.body.append(btn);
        if (typeof MutationObserver !== 'undefined') {
          shellObserver = new MutationObserver(() => {
            if (disposed || button !== btn) {
              shellObserver?.disconnect();
              shellObserver = null;
              return;
            }
            mountInBottomRight();
          });
          shellObserver.observe(document.body, { childList: true, subtree: true });
        }
      }
      button = btn;
      offRing = app.onRingChange?.((next) => {
        if (disposed) return;
        const prev = abortController;
        abortController = null;
        busy = false;
        try {
          prev?.abort();
        } catch {
          // Ignore abort listener errors.
        }
        cachedSpec = next?.spec ?? app.spec;
        overlooks = null;
        currentIndex = -1;
        setLabel('Next overlook (G)', false);
      });
      window.addEventListener('keydown', onKeyDown);
    },
    () => {
      // Optional exploration helper; ignore startup rejection handled by the shell.
    },
  );

  return () => {
    if (disposed) return;
    disposed = true;
    const stopRing = offRing;
    offRing = undefined;
    try {
      stopRing?.();
    } catch {
      // Continue cleanup even if ring-change disposer throws.
    }
    const prevAbort = abortController;
    abortController = null;
    busy = false;
    try {
      prevAbort?.abort();
    } catch {
      // Continue cleanup even if abort listeners throw.
    }
    if (typeof window !== 'undefined') {
      try {
        window.removeEventListener('keydown', onKeyDown);
      } catch {
        // Ignore removal errors.
      }
    }
    const obsRef = shellObserver;
    shellObserver = null;
    try {
      obsRef?.disconnect();
    } catch {
      // Ignore observer disconnect errors.
    }
    const btnRef = button;
    button = null;
    try {
      btnRef?.remove();
    } catch {
      // Ignore DOM removal errors.
    }
    const ownedStyleDoc = styleDoc;
    styleDoc = undefined;
    releaseOverlookStyle(ownedStyleDoc);
  };
}
