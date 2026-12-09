// Interactive point-and-click quick-jump overlay for `?flags=quick-jump` (#169).
// Press `T` (or click the floating button) to enter targeting mode, hover terrain or the
// overhead sky arch to preview sector/material/distance, and click to teleport cleanly.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import { type RingContext, ringContext } from '@arcward/worldgen';
import type { App, LiveViewPose } from '../app.ts';
import {
  formatQuickJumpBadge,
  planQuickJumpLanding,
  pointerRayDir,
  type QuickJumpLanding,
  type QuickJumpTarget,
  resolveQuickJumpTarget,
} from './target.ts';

/** Throttle live pointer hover raycasts to ~12 Hz so cursor movement stays light on CPU. */
const HOVER_THROTTLE_MS = 80;
/** Subtle comfort crossfade duration for arch jumps (<= 1 transition, skipped on reduced motion). */
const ARRIVAL_FADE_MS = 220;
/** Screen-edge padding for the floating reticle readout badge, CSS px. */
const BADGE_MARGIN_PX = 12;

export interface AttachQuickJumpOptions {
  /** Vertical field of view used to unproject pointer coordinates, radians. */
  fovRad?: number;
  /** Minimum ms between hover raycast refreshes (default 80 ms; tests may pass 0). */
  hoverThrottleMs?: number;
  /** Override target resolver (used by browser tests to inject deterministic hits). */
  resolveTarget?: (
    spec: RingSpec,
    ctx: RingContext,
    pos: RingPos,
    dir: readonly [number, number, number],
  ) => QuickJumpTarget;
  /** Override landing planner (used by tests). */
  planLanding?: (
    spec: RingSpec,
    ctx: RingContext,
    target: Extract<QuickJumpTarget, { kind: 'ground' | 'arch' }>,
    viewerYaw: number,
  ) => QuickJumpLanding;
  /** Optional comfort fade duration override (ms; 0 disables timer). */
  fadeMs?: number;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return type !== 'button' && type !== 'checkbox' && type !== 'radio' && type !== 'range';
  }
  return false;
}

function isInteractiveKeyTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = el.tagName?.toUpperCase();
  if (
    tag === 'BUTTON' ||
    tag === 'A' ||
    tag === 'SUMMARY' ||
    tag === 'INPUT' ||
    tag === 'SELECT' ||
    tag === 'TEXTAREA'
  ) {
    return true;
  }
  const role = el.getAttribute?.('role');
  if (
    role === 'button' ||
    role === 'link' ||
    role === 'menuitem' ||
    role === 'tab' ||
    role === 'switch'
  ) {
    return true;
  }
  if (typeof el.closest === 'function') {
    return el.closest('button, a[href], summary, [role="button"], [role="link"]') !== null;
  }
  return false;
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors so remaining cleanup steps always run.
  }
}

function hasOpenModalDialog(): boolean {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false;
  try {
    return document.querySelector('dialog[open]') != null;
  } catch {
    return false;
  }
}

function isCleanViewActive(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof document.querySelector === 'function') {
    try {
      return document.querySelector('.aw-ui.aw-clean, .aw-ui[hidden]') != null;
    } catch {
      return false;
    }
  }
  return false;
}

function prefersReducedMotion(): boolean {
  const win =
    (typeof document !== 'undefined' ? document.defaultView : null) ??
    (typeof window !== 'undefined' ? window : undefined);
  if (typeof win === 'undefined' || typeof win.matchMedia !== 'function') return false;
  try {
    return Boolean(win.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

/** Clamps a floating readout badge inside `[margin, viewSize - margin]`. */
export function clampBadgePosition(
  pointerX: number,
  pointerY: number,
  badgeW: number,
  badgeH: number,
  viewW: number,
  viewH: number,
  margin = BADGE_MARGIN_PX,
): { left: number; top: number } {
  const safeMargin = Number.isFinite(margin) && margin >= 0 ? margin : BADGE_MARGIN_PX;
  const safeW = Number.isFinite(viewW) && viewW > 0 ? viewW : 1280;
  const safeH = Number.isFinite(viewH) && viewH > 0 ? viewH : 720;
  const safeBW = Number.isFinite(badgeW) && badgeW >= 0 ? badgeW : 0;
  const safeBH = Number.isFinite(badgeH) && badgeH >= 0 ? badgeH : 0;
  const safePX = Number.isFinite(pointerX) ? pointerX : safeW * 0.5;
  const safePY = Number.isFinite(pointerY) ? pointerY : safeH * 0.5;
  const maxX = Math.max(safeMargin, safeW - safeMargin - safeBW);
  const maxY = Math.max(safeMargin, safeH - safeMargin - safeBH);
  const preferX = safePX + 20;
  const preferY = safePY - safeBH - 16;
  const left = Math.min(
    maxX,
    Math.max(safeMargin, preferX > maxX ? safePX - safeBW - 20 : preferX),
  );
  const top = Math.min(maxY, Math.max(safeMargin, preferY < safeMargin ? safePY + 20 : preferY));
  return { left, top };
}

/** Attaches the `?flags=quick-jump` targeting mode, shortcut (`T`), and floating toggle button. */
export function attachQuickJump(app: App, opts?: AttachQuickJumpOptions | null): () => void {
  if (!app || typeof app !== 'object') return () => {};
  const safeOpts: AttachQuickJumpOptions = opts && typeof opts === 'object' ? opts : {};
  const fovRad =
    typeof safeOpts.fovRad === 'number' && Number.isFinite(safeOpts.fovRad) && safeOpts.fovRad > 0
      ? safeOpts.fovRad
      : DEFAULT_FOV_RAD;
  const hoverThrottleMs =
    typeof safeOpts.hoverThrottleMs === 'number' &&
    Number.isFinite(safeOpts.hoverThrottleMs) &&
    safeOpts.hoverThrottleMs >= 0
      ? safeOpts.hoverThrottleMs
      : HOVER_THROTTLE_MS;
  const resolveTargetFn = safeOpts.resolveTarget ?? resolveQuickJumpTarget;
  const planLandingFn = safeOpts.planLanding ?? planQuickJumpLanding;
  const fadeMs =
    typeof safeOpts.fadeMs === 'number' && Number.isFinite(safeOpts.fadeMs) && safeOpts.fadeMs >= 0
      ? safeOpts.fadeMs
      : ARRIVAL_FADE_MS;

  let disposed = false;
  let active = false;
  let cachedSpec: RingSpec | undefined;
  let cachedCtx: RingContext | null = null;
  let lastEvalAt = -Infinity;
  let lastTarget: QuickJumpTarget = { kind: 'sky' };
  let pointerX = 0;
  let pointerY = 0;
  let lastSimSpec: RingSpec | undefined;
  let lastSimView: LiveViewPose | null = null;
  let offView: (() => void) | undefined;
  let offRingChange: (() => void) | undefined;
  let fadeTimer: ReturnType<typeof setTimeout> | null = null;

  let toggleBtn: HTMLButtonElement | null = null;
  let shellObserver: MutationObserver | null = null;
  let overlay: HTMLDivElement | null = null;
  let reticle: HTMLDivElement | null = null;
  let badge: HTMLDivElement | null = null;
  let veil: HTMLDivElement | null = null;

  const getContext = (spec: RingSpec): RingContext | null => {
    if (cachedSpec !== spec || !cachedCtx) {
      cachedSpec = spec;
      try {
        cachedCtx = ringContext(spec);
      } catch {
        cachedCtx = null;
      }
    }
    return cachedCtx;
  };

  const readPose = (spec: RingSpec): LiveViewPose | null =>
    app.readLiveView() ?? (lastSimSpec === spec ? lastSimView : null);

  const viewportSize = (): { width: number; height: number } => {
    const w = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const h = typeof window !== 'undefined' ? window.innerHeight : 720;
    return { width: Math.max(1, w), height: Math.max(1, h) };
  };

  const positionReticle = (x: number, y: number) => {
    if (reticle) {
      reticle.style.left = `${Math.round(x)}px`;
      reticle.style.top = `${Math.round(y)}px`;
    }
    if (badge) {
      const { width, height } = viewportSize();
      const rect = badge.getBoundingClientRect();
      const bw = rect.width > 0 ? rect.width : 240;
      const bh = rect.height > 0 ? rect.height : 30;
      const clamped = clampBadgePosition(x, y, bw, bh, width, height);
      badge.style.left = `${Math.round(clamped.left)}px`;
      badge.style.top = `${Math.round(clamped.top)}px`;
    }
  };

  const evaluateAt = (clientX: number, clientY: number, force = false): QuickJumpTarget => {
    const now = performance.now();
    const elapsed = now - lastEvalAt;
    if (!force && Number.isFinite(elapsed) && elapsed >= 0 && elapsed < hoverThrottleMs) {
      return lastTarget;
    }
    lastEvalAt = Number.isFinite(now) ? now : -Infinity;

    const spec = app.spec;
    const view = spec ? readPose(spec) : null;
    const ctx = spec && view ? getContext(spec) : null;
    if (!spec || !view || !ctx) {
      lastTarget = { kind: 'sky' };
    } else {
      const { width, height } = viewportSize();
      const ndcX = (clientX / width) * 2 - 1;
      const ndcY = 1 - (clientY / height) * 2;
      const dir = pointerRayDir(view.look[0], view.look[1], fovRad, ndcX, ndcY, width / height);
      lastTarget = resolveTargetFn(spec, ctx, view.pos, dir);
    }

    if (badge) {
      badge.textContent = formatQuickJumpBadge(lastTarget);
      badge.dataset.kind = lastTarget.kind;
    }
    if (reticle) {
      reticle.dataset.kind = lastTarget.kind;
    }
    positionReticle(clientX, clientY);
    return lastTarget;
  };

  const triggerArrivalVeil = () => {
    if (!veil || fadeMs <= 0 || prefersReducedMotion()) return;
    if (fadeTimer !== null) clearTimeout(fadeTimer);
    veil.style.transition = 'none';
    veil.style.opacity = '0.42';
    // Force layout flush so the fade-out transition animates cleanly.
    void veil.offsetWidth;
    veil.style.transition = `opacity ${fadeMs}ms ease-out`;
    veil.style.opacity = '0';
    fadeTimer = setTimeout(() => {
      fadeTimer = null;
      if (veil) veil.style.opacity = '0';
    }, fadeMs + 20);
  };

  const setActive = (next: boolean) => {
    if (disposed || active === next) return;
    active = next;
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
      toggleBtn.textContent = active ? 'Cancel jump (Esc)' : 'Quick-jump (T)';
    }
    if (overlay) {
      overlay.hidden = !active;
      overlay.style.display = active ? 'block' : 'none';
    }
    if (active) {
      app.exitPointerLock();
      const { width, height } = viewportSize();
      if (pointerX <= 0 && pointerY <= 0) {
        pointerX = width * 0.5;
        pointerY = height * 0.5;
      }
      lastEvalAt = -Infinity;
      evaluateAt(pointerX, pointerY, true);
    }
  };

  const executeJumpAt = (clientX: number, clientY: number): boolean => {
    const spec = app.spec;
    const sim = app.sim;
    const view = spec ? readPose(spec) : null;
    if (!spec || !sim || !view) return false;
    const target = evaluateAt(clientX, clientY, true);
    if (target.kind === 'sky') return false;
    const ctx = getContext(spec);
    if (!ctx) return false;

    const landing = planLandingFn(spec, ctx, target, view.look[0]);
    if (target.kind === 'arch') triggerArrivalVeil();
    sim.send({ v: 1, type: 'setMode', mode: landing.mode });
    sim.send({
      v: 1,
      type: 'teleport',
      pos: landing.pos,
      look: [landing.look[0], landing.look[1]],
    });
    obs.event('quick_jump.teleport', {
      kind: target.kind,
      sector: target.sector,
      distanceM: Math.round(target.distanceM),
      mode: landing.mode,
      exact: landing.exact,
    });
    setActive(false);
    return true;
  };

  const onKeyDown = (ev: KeyboardEvent) => {
    if (disposed || ev.defaultPrevented || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) {
      return;
    }
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (isEditableTarget(ev.target) || isEditableTarget(activeEl)) return;
    if (!ev.shiftKey && (ev.code === 'KeyT' || ev.key === 't' || ev.key === 'T')) {
      if (!active && (hasOpenModalDialog() || isCleanViewActive())) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      setActive(!active);
      return;
    }
    if (!active) return;
    if (ev.code === 'Escape' || ev.key === 'Escape') {
      if (hasOpenModalDialog()) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      setActive(false);
      return;
    }
    if (ev.code === 'Enter' || ev.code === 'Space') {
      if (hasOpenModalDialog() || isInteractiveKeyTarget(ev.target)) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      executeJumpAt(pointerX, pointerY);
    }
  };

  const onPointerMove = (ev: PointerEvent) => {
    if (!active) return;
    pointerX = ev.clientX;
    pointerY = ev.clientY;
    positionReticle(pointerX, pointerY);
    evaluateAt(pointerX, pointerY, false);
  };

  const onPointerDown = (ev: PointerEvent) => {
    if (!active) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.button === 2) {
      setActive(false);
      return;
    }
    if (ev.button !== 0) return;
    pointerX = ev.clientX;
    pointerY = ev.clientY;
    executeJumpAt(pointerX, pointerY);
  };

  const onContextMenu = (ev: MouseEvent) => {
    if (!active) return;
    ev.preventDefault();
    setActive(false);
  };

  void app.started.then(
    (ok) => {
      if (!ok || disposed || typeof document === 'undefined') return;

      const btnBaseStyle = [
        'padding:8px 12px',
        'border-radius:999px',
        'border:1px solid rgba(255,200,114,0.45)',
        'background:rgba(10,13,20,0.84)',
        'color:#f3f6fb',
        'font:500 13px/1.2 system-ui,-apple-system,sans-serif',
        'cursor:pointer',
        'backdrop-filter:blur(6px)',
      ];
      const applyBtnPlacement = (hosted: boolean) => {
        btn.style.cssText = [
          ...(hosted
            ? ['pointer-events:auto', 'flex:0 0 auto', 'align-self:flex-end']
            : ['position:fixed', 'right:16px', 'bottom:58px', 'z-index:20']),
          ...btnBaseStyle,
        ].join(';');
      };

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.flag = 'quick-jump';
      btn.textContent = 'Quick-jump (T)';
      btn.setAttribute('aria-pressed', 'false');
      btn.setAttribute('aria-label', 'Toggle point-and-click quick-jump targeting (shortcut T)');
      applyBtnPlacement(false);
      btn.addEventListener('click', () => {
        setActive(!active);
      });

      const ov = document.createElement('div');
      ov.dataset.flag = 'quick-jump-overlay';
      ov.hidden = true;
      // Keep targeting overlay strictly below `.aw-ui` (z-index: 10) when the toggle button is
      // hosted inside `.aw-area.aw-bottom-right` so `Cancel jump (Esc)` remains clickable (#1337).
      ov.style.cssText = [
        'position:fixed',
        'inset:0',
        'z-index:15',
        'display:none',
        'cursor:crosshair',
        'pointer-events:auto',
        'user-select:none',
      ].join(';');
      ov.addEventListener('pointermove', onPointerMove);
      ov.addEventListener('pointerdown', onPointerDown);
      ov.addEventListener('contextmenu', onContextMenu);

      const ret = document.createElement('div');
      ret.dataset.role = 'quick-jump-reticle';
      ret.setAttribute('aria-hidden', 'true');
      ret.style.cssText = [
        'position:fixed',
        'width:28px',
        'height:28px',
        'margin-left:-14px',
        'margin-top:-14px',
        'border-radius:50%',
        'border:2px solid #ffc872',
        'box-shadow:0 0 0 1px rgba(10,13,20,0.9), inset 0 0 0 1px rgba(10,13,20,0.9)',
        'pointer-events:none',
      ].join(';');

      const bdg = document.createElement('div');
      bdg.dataset.role = 'quick-jump-badge';
      bdg.setAttribute('role', 'status');
      bdg.setAttribute('aria-live', 'polite');
      bdg.style.cssText = [
        'position:fixed',
        'padding:5px 10px',
        'border-radius:8px',
        'border:1px solid rgba(255,200,114,0.45)',
        'background:rgba(10,13,20,0.9)',
        'color:#f3f6fb',
        'font:500 12px/1.3 system-ui,-apple-system,sans-serif',
        'font-variant-numeric:tabular-nums',
        'white-space:nowrap',
        'pointer-events:none',
        'box-shadow:0 6px 20px rgba(0,0,0,0.45)',
      ].join(';');

      const vEl = document.createElement('div');
      vEl.dataset.role = 'quick-jump-veil';
      vEl.setAttribute('aria-hidden', 'true');
      vEl.style.cssText = [
        'position:fixed',
        'inset:0',
        'z-index:16',
        'background:#0a0d14',
        'opacity:0',
        'pointer-events:none',
      ].join(';');

      const mountInBottomRight = (): boolean => {
        const area =
          typeof document.querySelector === 'function'
            ? document.querySelector<HTMLElement>('.aw-area.aw-bottom-right')
            : null;
        if (!area) return false;
        applyBtnPlacement(true);
        ov.style.zIndex = '9';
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

      ov.append(ret, bdg);
      document.body.append(ov, vEl);
      if (!mountInBottomRight()) {
        document.body.append(btn);
        if (typeof MutationObserver !== 'undefined') {
          shellObserver = new MutationObserver(() => {
            if (disposed || toggleBtn !== btn) {
              shellObserver?.disconnect();
              shellObserver = null;
              return;
            }
            mountInBottomRight();
          });
          shellObserver.observe(document.body, { childList: true, subtree: true });
        }
      }
      toggleBtn = btn;
      overlay = ov;
      reticle = ret;
      badge = bdg;
      veil = vEl;

      offView = app.sim?.on('view', (m) => {
        lastSimSpec = app.spec;
        lastSimView = { tick: 1, pos: m.pos, look: m.look };
      });
      offRingChange = app.onRingChange?.(() => {
        if (disposed) return;
        setActive(false);
        cachedSpec = undefined;
        cachedCtx = null;
        lastSimSpec = undefined;
        lastSimView = null;
        lastTarget = { kind: 'sky' };
        lastEvalAt = -Infinity;
      });
      window.addEventListener('keydown', onKeyDown, true);
    },
    () => {
      // Optional exploration flag; startup errors are handled by the shell.
    },
  );

  return () => {
    disposed = true;
    active = false;
    if (fadeTimer !== null) {
      const t = fadeTimer;
      fadeTimer = null;
      safeCall(() => clearTimeout(t));
    }
    const offR = offRingChange;
    offRingChange = undefined;
    safeCall(offR);
    const offV = offView;
    offView = undefined;
    safeCall(offV);
    if (typeof window !== 'undefined') {
      safeCall(() => window.removeEventListener('keydown', onKeyDown, true));
    }
    const obsRef = shellObserver;
    shellObserver = null;
    safeCall(() => obsRef?.disconnect());
    const ovRef = overlay;
    const vRef = veil;
    const btnRef = toggleBtn;
    overlay = null;
    reticle = null;
    badge = null;
    veil = null;
    toggleBtn = null;
    safeCall(() => ovRef?.remove());
    safeCall(() => vRef?.remove());
    safeCall(() => btnRef?.remove());
  };
}
