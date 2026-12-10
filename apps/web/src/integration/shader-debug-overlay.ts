// Lazy-loaded UI overlay for `?flags=shader-debug` (#265):
// - Zero-reload mode switcher (`1`-`4` keys or pill clicks + split divider slider)
// - On-demand 1x1 pixel depth/distance/worldPos/normal probe crosshair
// - Side-by-side GPU pass budget strip (`gpu.sky`, `gpu.terrain`, `gpu.atmosphere`, `gpu.tonemap`, ...)
import {
  classifyMetric,
  FRAME_BUDGET_MS,
  type ObsRecord,
  PROTOCOL_VERSION,
  type ShaderDebugMode,
  type ShaderDebugProbe,
} from '@arcward/core';
import type { Sink } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

export interface ShaderDebugOverlayOptions {
  readonly app: App;
  readonly canvas?: HTMLCanvasElement;
  readonly parent?: HTMLElement;
  /** Throttle interval for continuous hover probing (ms). Default 80 ms. */
  readonly hoverThrottleMs?: number;
}

export const SHADER_DEBUG_MODES: readonly {
  readonly mode: ShaderDebugMode;
  readonly key: string;
  readonly label: string;
}[] = [
  { mode: 'split', key: '1', label: 'Split' },
  { mode: 'depth', key: '2', label: 'Depth' },
  { mode: 'normals', key: '3', label: 'Normals' },
  { mode: 'distance', key: '4', label: 'Distance' },
];

export const CORE_GPU_PASSES: readonly string[] = ['sky', 'terrain', 'atmosphere', 'tonemap'];

export interface FormattedProbeReadout {
  readonly pixel: string;
  readonly depth: string;
  readonly distance: string;
  readonly worldPos: string;
  readonly normal: string;
}

export interface GpuBudgetSample {
  readonly pass: string;
  readonly p50: number;
  readonly p95: number;
  readonly status: 'pending' | 'ok' | 'warn' | 'over';
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  const clamped = Math.max(0, Math.min(1, v));
  return clamped === 0 ? 0 : clamped;
}

function normZero(v: number): number {
  return v === 0 ? 0 : v;
}

/** Formats metres concisely for inspection readouts. */
export function formatDistanceM(distanceM: number): string {
  if (!Number.isFinite(distanceM) || distanceM < 0) return 'sky (inf)';
  const safeDistance = normZero(distanceM);
  if (safeDistance < 10) return `${safeDistance.toFixed(2)} m`;
  if (safeDistance < 1000) return `${safeDistance.toFixed(1)} m`;
  return `${(safeDistance / 1000).toFixed(2)} km`;
}

/** Formats a `ShaderDebugProbe` into aligned monospace display lines. */
export function formatProbeReadout(probe: ShaderDebugProbe): FormattedProbeReadout {
  if (!probe || typeof probe !== 'object' || Array.isArray(probe)) {
    return {
      pixel: '—, —',
      depth: '0.000000 (sky)',
      distance: 'sky (inf)',
      worldPos: '—',
      normal: '—',
    };
  }
  const pixelX = Number.isFinite(probe.normX) ? normZero(probe.normX).toFixed(3) : '—';
  const pixelY = Number.isFinite(probe.normY) ? normZero(probe.normY).toFixed(3) : '—';
  const pixel = `${pixelX}, ${pixelY}`;
  const rawWorldPos = Array.isArray(probe.worldPos) ? probe.worldPos : null;
  if (
    !Number.isFinite(probe.depth) ||
    !(probe.depth > 0) ||
    !rawWorldPos ||
    rawWorldPos.length < 3
  ) {
    return {
      pixel,
      depth: '0.000000 (sky)',
      distance: 'sky (inf)',
      worldPos: '—',
      normal: '—',
    };
  }
  const [wx, wy, wz] = rawWorldPos;
  const worldPos =
    Number.isFinite(wx) && Number.isFinite(wy) && Number.isFinite(wz)
      ? `(${normZero(wx).toFixed(2)}, ${normZero(wy).toFixed(2)}, ${normZero(wz).toFixed(2)}) m`
      : '—';
  const rawNormal = Array.isArray(probe.normal) ? probe.normal : null;
  const normalStr =
    rawNormal &&
    rawNormal.length >= 3 &&
    Number.isFinite(rawNormal[0]) &&
    Number.isFinite(rawNormal[1]) &&
    Number.isFinite(rawNormal[2])
      ? `(${normZero(rawNormal[0]).toFixed(3)}, ${normZero(rawNormal[1]).toFixed(3)}, ${normZero(rawNormal[2]).toFixed(3)})`
      : 'degenerate';
  return {
    pixel,
    depth: normZero(probe.depth).toFixed(6),
    distance: formatDistanceM(probe.distanceM),
    worldPos,
    normal: normalStr,
  };
}

/** Collects and formats latest GPU pass histograms into side-by-side budget rows. */
export function buildGpuBudgetRows(
  samples: ReadonlyMap<string, { readonly p50: number; readonly p95: number }>,
  budgetMs: number = FRAME_BUDGET_MS.gpu,
): GpuBudgetSample[] {
  const safeBudget = Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : FRAME_BUDGET_MS.gpu;
  const hasMapApi =
    samples != null &&
    typeof samples === 'object' &&
    typeof samples.keys === 'function' &&
    typeof samples.get === 'function';
  const seen = new Set<string>(CORE_GPU_PASSES);
  const extras = hasMapApi
    ? [...samples.keys()].filter((p) => typeof p === 'string' && !seen.has(p)).sort()
    : [];
  const order = [...CORE_GPU_PASSES, ...extras];
  return order.map((pass) => {
    const s = hasMapApi ? samples.get(pass) : undefined;
    if (
      !s ||
      typeof s !== 'object' ||
      Array.isArray(s) ||
      !Number.isFinite(s.p50) ||
      !Number.isFinite(s.p95) ||
      s.p50 < 0 ||
      s.p95 < 0
    ) {
      return { pass, p50: 0, p95: 0, status: 'pending' };
    }
    const p50 = normZero(s.p50);
    const p95 = normZero(s.p95);
    const ratio = safeBudget > 0 ? p95 / safeBudget : 0;
    const status = ratio > 1 ? 'over' : ratio > 0.8 ? 'warn' : 'ok';
    return { pass, p50, p95, status };
  });
}

type ShaderDebugDocLike = {
  readonly activeElement?: Element | null;
  readonly documentElement?: { readonly classList?: { contains(token: string): boolean } } | null;
  readonly querySelector?: (selector: string) => Element | null;
};

type ShaderDebugKeyEventLike = Pick<
  KeyboardEvent,
  'key' | 'defaultPrevented' | 'repeat' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'target'
> & {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly composedPath?: () => EventTarget[];
};

function isEditableOrModalBlocked(e: ShaderDebugKeyEventLike, doc?: ShaderDebugDocLike): boolean {
  if (!e || typeof e !== 'object') return true;
  if (
    e.defaultPrevented ||
    e.repeat ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.shiftKey
  ) {
    return true;
  }
  const d = doc ?? (typeof document !== 'undefined' ? document : undefined);
  try {
    if (hasOpenModalDialog(d as Pick<Document, 'querySelector'> | undefined)) return true;
    if (
      typeof d?.querySelector === 'function' &&
      d.querySelector('[aria-modal="true"]:not([hidden])') !== null
    ) {
      return true;
    }
  } catch {
    return true;
  }
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(d?.activeElement ?? null)) {
    return true;
  }
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableKeyTarget(node)) return true;
        }
      }
    } catch {
      // Ignore broken composedPath implementations.
    }
  }
  return false;
}

/** True when a keyboard shortcut should not mutate `?flags=shader-debug`. */
export function shouldIgnoreShaderDebugKey(
  e: ShaderDebugKeyEventLike,
  doc?: ShaderDebugDocLike,
): boolean {
  return isEditableOrModalBlocked(e, doc);
}

function normalizedFromClient(
  clientX: number,
  clientY: number,
  canvas?: HTMLCanvasElement,
): { normX: number; normY: number } {
  let rect: DOMRect | undefined;
  try {
    rect = canvas?.getBoundingClientRect?.();
  } catch {
    rect = undefined;
  }
  const hasRect =
    rect != null &&
    Number.isFinite(rect.left) &&
    Number.isFinite(rect.top) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0;
  const left = hasRect && rect ? rect.left : 0;
  const top = hasRect && rect ? rect.top : 0;
  const winW =
    typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
      ? window.innerWidth
      : 1;
  const winH =
    typeof window !== 'undefined' && Number.isFinite(window.innerHeight) && window.innerHeight > 0
      ? window.innerHeight
      : 1;
  const width = hasRect && rect ? rect.width : winW;
  const height = hasRect && rect ? rect.height : winH;
  return {
    normX: clamp01((clientX - left) / width),
    normY: clamp01((clientY - top) / height),
  };
}

function stopCanvasPointerCapture(el: HTMLElement): void {
  const stop = (e: Event) => e.stopPropagation();
  el.addEventListener('pointerdown', stop);
  el.addEventListener('mousedown', stop);
  el.addEventListener('click', stop);
}

/** Mounts the floating shader-debug toolbar, crosshair probe layer, and GPU budget strip. */
export function mountShaderDebugOverlay(opts: ShaderDebugOverlayOptions): () => void {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : undefined;
  const app = safeOpts?.app;
  if (!app || typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return () => {};
  }
  const canvas = safeOpts.canvas;
  const parent = safeOpts.parent ?? document.body;
  if (!parent || typeof parent.append !== 'function') {
    return () => {};
  }
  const rawThrottle = safeOpts.hoverThrottleMs;
  const hoverThrottleMs =
    typeof rawThrottle === 'number' && Number.isFinite(rawThrottle)
      ? Math.max(16, rawThrottle)
      : 80;

  let mode: ShaderDebugMode = 'split';
  let splitX = 0.5;
  let probing = false;
  let lastProbeSentMs = -hoverThrottleMs;
  let stopped = false;

  const gpuSamples = new Map<string, { p50: number; p95: number }>();

  const root = document.createElement('div');
  root.dataset.shaderDebug = 'root';
  root.style.cssText = [
    'position:fixed',
    'left:12px',
    'bottom:12px',
    'z-index:25',
    'pointer-events:none',
    'font:12px/1.35 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
    'color:#f1f5f9',
  ].join(';');

  const panel = document.createElement('section');
  panel.setAttribute('aria-label', 'Shader debug controls');
  panel.style.cssText = [
    'pointer-events:auto',
    'background:rgba(11,15,23,0.9)',
    'backdrop-filter:blur(8px)',
    'border:1px solid rgba(148,163,184,0.35)',
    'border-radius:10px',
    'padding:8px 10px',
    'box-shadow:0 8px 24px rgba(0,0,0,0.45)',
    'display:flex',
    'flex-direction:column',
    'gap:6px',
    'box-sizing:border-box',
    'min-width:296px',
    'max-width:min(440px, calc(100dvw - 24px))',
  ].join(';');
  stopCanvasPointerCapture(panel);

  // Row 1: mode pills (1-4) + Probe toggle
  const topRow = document.createElement('div');
  topRow.style.cssText = 'display:flex;align-items:center;gap:4px;flex-wrap:wrap;';

  const modeButtons = new Map<ShaderDebugMode, HTMLButtonElement>();
  const styleBtn = (btn: HTMLButtonElement, active: boolean) => {
    btn.style.cssText = [
      'appearance:none',
      'min-height:28px',
      'min-width:28px',
      'padding:4px 8px',
      'border-radius:6px',
      'font:inherit',
      'cursor:pointer',
      active
        ? 'background:#0284c7;color:#ffffff;border:1px solid #38bdf8;font-weight:600'
        : 'background:rgba(30,41,59,0.9);color:#e2e8f0;border:1px solid rgba(148,163,184,0.35)',
    ].join(';');
  };

  const syncModeUi = (nextMode: ShaderDebugMode) => {
    mode = nextMode;
    for (const [m, btn] of modeButtons) {
      const active = m === mode;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      styleBtn(btn, active);
    }
    splitRow.hidden = mode !== 'split';
  };

  const applyMode = (nextMode: ShaderDebugMode) => {
    if (stopped) return;
    syncModeUi(nextMode);
    try {
      app.render?.send({
        v: PROTOCOL_VERSION,
        type: 'setShaderDebug',
        mode,
        ...(mode === 'split' ? { splitX } : {}),
      });
    } catch {
      // Keep overlay responsive if the render bridge is closed or unavailable.
    }
  };

  for (const item of SHADER_DEBUG_MODES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.shaderDebugMode = item.mode;
    btn.textContent = `[${item.key}] ${item.label}`;
    btn.addEventListener('click', () => applyMode(item.mode));
    modeButtons.set(item.mode, btn);
    topRow.append(btn);
  }

  const probeBtn = document.createElement('button');
  probeBtn.type = 'button';
  probeBtn.dataset.shaderDebugProbeToggle = '1';
  probeBtn.textContent = '[P] Probe';
  probeBtn.setAttribute('aria-pressed', 'false');
  styleBtn(probeBtn, false);

  const centerBtn = document.createElement('button');
  centerBtn.type = 'button';
  centerBtn.dataset.shaderDebugProbeCenter = '1';
  centerBtn.title = 'Sample screen center (0.5, 0.5)';
  centerBtn.textContent = 'Center';
  styleBtn(centerBtn, false);

  topRow.append(probeBtn, centerBtn);

  // Row 2: Split divider slider (split mode only)
  const splitRow = document.createElement('label');
  splitRow.style.cssText = 'display:flex;align-items:center;gap:8px;color:#cbd5e1;';
  const splitTitle = document.createElement('span');
  splitTitle.textContent = 'Split';
  const splitInput = document.createElement('input');
  splitInput.type = 'range';
  splitInput.min = '0';
  splitInput.max = '100';
  splitInput.value = String(Math.round(splitX * 100));
  splitInput.setAttribute('aria-label', 'Split screen divider');
  splitInput.style.cssText = 'flex:1;min-width:100px;accent-color:#38bdf8;';
  const splitPct = document.createElement('span');
  splitPct.textContent = '50%';
  splitInput.addEventListener('input', () => {
    if (stopped) return;
    const pct = Number(splitInput.value);
    splitX = clamp01(pct / 100);
    splitPct.textContent = `${Math.round(splitX * 100)}%`;
    try {
      app.render?.send({ v: PROTOCOL_VERSION, type: 'setShaderDebug', mode, splitX });
    } catch {
      // Ignore send errors on closed render bridges.
    }
  });
  splitRow.append(splitTitle, splitInput, splitPct);

  // Row 3: Pixel probe readout
  const probeBox = document.createElement('div');
  probeBox.dataset.shaderDebugReadout = '1';
  probeBox.style.cssText = [
    'display:grid',
    'grid-template-columns:auto 1fr',
    'gap:2px 8px',
    'padding:5px 7px',
    'border-radius:6px',
    'background:rgba(15,23,42,0.85)',
    'border:1px solid rgba(148,163,184,0.2)',
    'font-size:11px',
  ].join(';');

  const makeReadoutRow = (label: string, initial: string): HTMLElement => {
    const k = document.createElement('span');
    k.textContent = label;
    k.style.color = '#94a3b8';
    const v = document.createElement('span');
    v.textContent = initial;
    v.style.color = '#f8fafc';
    probeBox.append(k, v);
    return v;
  };
  const valPx = makeReadoutRow('px', 'click Probe or Center');
  const valDepth = makeReadoutRow('z', '—');
  const valDist = makeReadoutRow('dist', '—');
  const valPos = makeReadoutRow('pos', '—');
  const valNorm = makeReadoutRow('norm', '—');

  // Row 4: GPU pass budget bar
  const budgetStrip = document.createElement('div');
  budgetStrip.dataset.shaderDebugBudgets = '1';
  budgetStrip.style.cssText = [
    'display:flex',
    'gap:6px',
    'flex-wrap:wrap',
    'padding-top:4px',
    'border-top:1px solid rgba(148,163,184,0.2)',
    'font-size:11px',
  ].join(';');

  const renderBudgets = () => {
    const rows = buildGpuBudgetRows(gpuSamples);
    budgetStrip.textContent = '';
    for (const row of rows) {
      const chip = document.createElement('span');
      chip.dataset.gpuPass = row.pass;
      chip.style.cssText = [
        'display:inline-flex',
        'align-items:center',
        'gap:4px',
        'padding:2px 6px',
        'border-radius:5px',
        'background:rgba(30,41,59,0.75)',
        row.status === 'over'
          ? 'border:1px solid #f87171;color:#fecaca'
          : row.status === 'warn'
            ? 'border:1px solid #fbbf24;color:#fde68a'
            : 'border:1px solid rgba(148,163,184,0.25);color:#cbd5e1',
      ].join(';');
      chip.textContent =
        row.status === 'pending' ? `${row.pass}: —` : `${row.pass}: ${row.p95.toFixed(2)}ms`;
      budgetStrip.append(chip);
    }
  };
  renderBudgets();

  // Crosshair overlay (active only while Probe mode is armed)
  const probeLayer = document.createElement('div');
  probeLayer.dataset.shaderDebugProbeLayer = '1';
  probeLayer.hidden = true;
  probeLayer.style.cssText =
    'position:fixed;inset:0;z-index:24;cursor:crosshair;pointer-events:auto;';

  const reticle = document.createElement('div');
  reticle.dataset.shaderDebugReticle = '1';
  reticle.hidden = true;
  reticle.style.cssText = [
    'position:fixed',
    'width:12px',
    'height:12px',
    'margin:-6px 0 0 -6px',
    'border-radius:999px',
    'border:2px solid #38bdf8',
    'box-shadow:0 0 0 1px rgba(15,23,42,0.9)',
    'pointer-events:none',
  ].join(';');
  probeLayer.append(reticle);

  const sendProbe = (normX: number, normY: number, force = false) => {
    if (stopped) return;
    const now = performance.now();
    if (!force && now - lastProbeSentMs < hoverThrottleMs) return;
    lastProbeSentMs = now;
    const safeNormX = clamp01(normX);
    const safeNormY = clamp01(normY);
    let rect: DOMRect | undefined;
    try {
      rect = canvas?.getBoundingClientRect?.();
    } catch {
      rect = undefined;
    }
    if (
      rect &&
      Number.isFinite(rect.left) &&
      Number.isFinite(rect.top) &&
      Number.isFinite(rect.width) &&
      Number.isFinite(rect.height) &&
      rect.width > 0 &&
      rect.height > 0
    ) {
      reticle.style.left = `${(rect.left + safeNormX * rect.width).toFixed(1)}px`;
      reticle.style.top = `${(rect.top + safeNormY * rect.height).toFixed(1)}px`;
    } else {
      reticle.style.left = `${(safeNormX * 100).toFixed(3)}%`;
      reticle.style.top = `${(safeNormY * 100).toFixed(3)}%`;
    }
    reticle.hidden = false;
    try {
      app.render?.send({
        v: PROTOCOL_VERSION,
        type: 'probeShaderDebug',
        normX: safeNormX,
        normY: safeNormY,
      });
    } catch {
      // Ignore send errors on closed render bridges.
    }
  };

  const setProbing = (next: boolean) => {
    if (stopped) return;
    probing = next;
    probeBtn.setAttribute('aria-pressed', probing ? 'true' : 'false');
    styleBtn(probeBtn, probing);
    probeLayer.hidden = !probing;
    if (probing) {
      try {
        app.exitPointerLock?.();
      } catch {
        // Ignore unavailable pointer-lock exit in non-locked hosts.
      }
      sendProbe(0.5, 0.5, true);
    }
  };

  probeBtn.addEventListener('click', () => setProbing(!probing));
  centerBtn.addEventListener('click', () => sendProbe(0.5, 0.5, true));

  const isOverlayBlocked = (): boolean => {
    try {
      if (hasOpenModalDialog()) return true;
      return (
        typeof document !== 'undefined' &&
        typeof document.querySelector === 'function' &&
        document.querySelector('[aria-modal="true"]:not([hidden])') !== null
      );
    } catch {
      return true;
    }
  };

  probeLayer.addEventListener('pointerdown', (e) => {
    if (stopped || !probing) return;
    if (isOverlayBlocked()) {
      setProbing(false);
      return;
    }
    e.stopPropagation();
    const { normX, normY } = normalizedFromClient(e.clientX, e.clientY, canvas);
    sendProbe(normX, normY, true);
  });
  probeLayer.addEventListener('pointermove', (e) => {
    if (stopped || !probing) return;
    const { normX, normY } = normalizedFromClient(e.clientX, e.clientY, canvas);
    sendProbe(normX, normY, false);
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (stopped || shouldIgnoreShaderDebugKey(e)) return;
    if (e.key === 'Escape' && probing) {
      e.preventDefault();
      e.stopPropagation();
      setProbing(false);
      return;
    }
    if (e.key === '1') applyMode('split');
    else if (e.key === '2') applyMode('depth');
    else if (e.key === '3') applyMode('normals');
    else if (e.key === '4') applyMode('distance');
    else if (e.key === 'p' || e.key === 'P') setProbing(!probing);
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    try {
      window.addEventListener('keydown', onKeyDown);
    } catch {
      // Ignore non-standard window targets.
    }
  }

  let offProbe: (() => void) | undefined;
  try {
    offProbe = app.render?.on('shaderDebugProbe', (msg) => {
      if (stopped || !msg) return;
      const fmt = formatProbeReadout(msg);
      valPx.textContent = fmt.pixel;
      valDepth.textContent = fmt.depth;
      valDist.textContent = fmt.distance;
      valPos.textContent = fmt.worldPos;
      valNorm.textContent = fmt.normal;
    });
  } catch {
    offProbe = undefined;
  }

  const sink: Sink = {
    name: 'shader-debug-gpu-budgets',
    write(records: readonly ObsRecord[]) {
      if (stopped || !Array.isArray(records)) return;
      let dirty = false;
      for (const r of records) {
        if (!r || typeof r !== 'object' || r.k !== 'hist') continue;
        if (!Number.isFinite(r.p50) || !Number.isFinite(r.p95) || r.p50 < 0 || r.p95 < 0) continue;
        const cls = classifyMetric('hist', r.n, r.th);
        if (cls?.group !== 'gpuPass') continue;
        if (!gpuSamples.has(cls.pass) && gpuSamples.size >= 64) continue;
        gpuSamples.set(cls.pass, { p50: normZero(r.p50), p95: normZero(r.p95) });
        dirty = true;
      }
      if (dirty && !stopped) renderBudgets();
    },
  };
  try {
    app.hub?.addSink?.(sink);
  } catch {
    // Keep overlay usable even if telemetry hub rejects sink registration.
  }

  syncModeUi('split');
  panel.append(topRow, splitRow, probeBox, budgetStrip);
  root.append(probeLayer, panel);
  try {
    parent.append(root);
  } catch {
    // Ignore mount error; cleanup still tears down listeners and sinks.
  }

  return () => {
    if (stopped) return;
    stopped = true;
    probing = false;
    for (const cleanup of [
      () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('keydown', onKeyDown);
        }
      },
      () => offProbe?.(),
      () => app.hub?.removeSink?.(sink),
      () => gpuSamples.clear(),
      () => root.remove(),
    ]) {
      try {
        cleanup();
      } catch {
        // Ensure full teardown even if a listener/sink/DOM node throws.
      }
    }
  };
}
