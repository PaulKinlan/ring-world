// ?flags=hdr-test-pattern: the HDR test pattern over the game, so the by-eye check of the
// canvas encoding (docs/log/2026-12-11-render-hdr-output.md) is one link on the deployed
// site. Workbench pages are only served by the dev server. It has its own small canvas and
// GPU device and does not touch the game's renderer.
import type { OutputRange } from '@arcward/core';

export const HDR_TEST_PATTERN_FLAG = 'hdr-test-pattern';
export const HDR_TEST_PATTERN_ID = 'aw-hdr-test-pattern';

export interface HdrTestPatternHandle {
  readonly ready: Promise<void>;
  /** What the canvas really is, once ready. */
  readonly effective: OutputRange | undefined;
  set(range: OutputRange): void;
  stop(): void;
}

export function statusText(info: {
  screenIsHdr: boolean;
  requested: OutputRange;
  effective: OutputRange;
  format: string;
}): string {
  const refused = info.requested === 'extended' && info.effective === 'standard';
  return [
    `Screen reports HDR: ${info.screenIsHdr ? 'yes' : 'no'}`,
    `Asked for: ${info.requested}`,
    `Canvas is: ${info.effective}${refused ? ' (this browser did not keep extended)' : ''}`,
    `Canvas format: ${info.format}`,
    'On an HDR screen with Extended, the bottom wedge shows seven steps, each brighter than the last. With Standard it is one flat white.',
  ].join('\n');
}

export function mountHdrTestPattern(doc: Document = document): HdrTestPatternHandle {
  const win = doc.defaultView;
  const root = doc.createElement('div');
  root.id = HDR_TEST_PATTERN_ID;
  root.style.cssText =
    'position:fixed;inset:0;z-index:var(--aw-z-hud-popover, 50);background:#000;color:#fff;display:flex;flex-direction:column;font:14px/1.4 system-ui,sans-serif;';
  const bar = doc.createElement('div');
  bar.style.cssText = 'display:flex;gap:8px;align-items:center;padding:8px 12px;flex-wrap:wrap;';
  const title = doc.createElement('strong');
  title.textContent = 'HDR test pattern';
  bar.appendChild(title);
  const buttons = new Map<OutputRange, HTMLButtonElement>();
  for (const [range, label] of [
    ['extended', 'Extended'],
    ['standard', 'Standard'],
  ] as const) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = label;
    btn.dataset.range = range;
    btn.style.cssText = 'padding:6px 12px;';
    btn.addEventListener('click', () => handle.set(range));
    buttons.set(range, btn);
    bar.appendChild(btn);
  }
  const close = doc.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  close.style.cssText = 'padding:6px 12px;margin-left:auto;';
  close.addEventListener('click', () => handle.stop());
  bar.appendChild(close);
  const canvas = doc.createElement('canvas');
  canvas.style.cssText = 'flex:1;min-height:0;width:100%;display:block;';
  const status = doc.createElement('pre');
  status.setAttribute('role', 'status');
  status.style.cssText = 'margin:0;padding:8px 12px;white-space:pre-wrap;font:inherit;';
  status.textContent = 'Starting...';
  root.append(bar, canvas, status);
  doc.body.appendChild(root);

  let stopped = false;
  let pending: OutputRange | null = null;
  let effective: OutputRange | undefined;
  let device: GPUDevice | undefined;
  let raf = 0;

  const ready = (async () => {
    const { CanvasOutput, HdrTestPattern } = await import('./render-shim.ts');
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error('WebGPU is not available in this browser.');
    device = await adapter.requestDevice();
    if (stopped) {
      device.destroy();
      return;
    }
    const dev = device;
    const hdrQuery = win?.matchMedia?.('(dynamic-range: high)');
    const out = new CanvasOutput(
      canvas,
      dev,
      navigator.gpu.getPreferredCanvasFormat(),
      false,
      'extended',
    );
    const pattern = new HdrTestPattern(dev);
    let dirty = true;
    hdrQuery?.addEventListener?.('change', () => {
      dirty = true;
    });
    const frame = (): void => {
      if (stopped) return;
      if (pending !== null) {
        out.setOutputRange(pending);
        pending = null;
        dirty = true;
      }
      const dpr = Math.min(win?.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (w !== out.width || h !== out.height) {
        out.resize(w, h);
        dirty = true;
      }
      if (dirty) {
        dirty = false;
        const encoder = dev.createCommandEncoder();
        pattern.draw(encoder, out.current().createView(), out.format, out.effectiveRange);
        dev.queue.submit([encoder.finish()]);
        effective = out.effectiveRange;
        for (const [range, btn] of buttons) {
          btn.setAttribute('aria-pressed', String(out.requestedRange === range));
        }
        status.textContent = statusText({
          screenIsHdr: hdrQuery?.matches === true,
          requested: out.requestedRange,
          effective: out.effectiveRange,
          format: out.format,
        });
      }
      raf = requestAnimationFrame(frame);
    };
    frame();
  })();
  ready.catch((err: unknown) => {
    status.textContent = err instanceof Error ? err.message : String(err);
  });

  const handle: HdrTestPatternHandle = {
    ready,
    get effective() {
      return effective;
    },
    set(range) {
      pending = range;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (raf) cancelAnimationFrame(raf);
      root.remove();
      device?.destroy();
    },
  };
  return handle;
}
