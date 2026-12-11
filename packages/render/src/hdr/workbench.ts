// The HDR output workbench (`packages/render/workbench/hdr.html`): the test pattern on a
// canvas that can be switched between standard and extended range while it runs. It is the
// by-eye check for render-hdr-output: on an HDR screen the wedge must show seven distinct
// steps with the toggle on Extended, and one flat white with it on Standard.
import type { OutputRange } from '@arcward/core';
import { CanvasOutput } from '../frame/output.ts';
import { HdrTestPattern } from './test-pattern.ts';

export interface HdrWorkbench {
  readonly requested: OutputRange;
  readonly effective: OutputRange;
  readonly format: GPUTextureFormat;
  readonly screenIsHdr: boolean;
  readonly errors: readonly string[];
  set(range: OutputRange): void;
  toggle(): void;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing #${id}`);
  return node as T;
}

export async function mountHdrWorkbench(): Promise<HdrWorkbench> {
  const canvas = el<HTMLCanvasElement>('hdr-canvas');
  const status = el<HTMLPreElement>('status');
  const buttons: Record<OutputRange, HTMLButtonElement> = {
    standard: el<HTMLButtonElement>('range-standard'),
    extended: el<HTMLButtonElement>('range-extended'),
  };
  const errors: string[] = [];
  const fail = (message: string): void => {
    errors.push(message);
    const box = el<HTMLDivElement>('err');
    box.style.display = 'block';
    box.textContent = errors.join('\n');
  };

  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) {
    fail('WebGPU is not available in this browser.');
    throw new Error('no WebGPU adapter');
  }
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', (e) => {
    fail((e as GPUUncapturedErrorEvent).error.message);
  });
  void device.lost.then((info) => {
    if (info.reason !== 'destroyed') fail(`device lost: ${info.message}`);
  });

  const hdrQuery = matchMedia('(dynamic-range: high)');
  const start: OutputRange =
    new URLSearchParams(location.search).get('range') === 'standard' ? 'standard' : 'extended';
  const out = new CanvasOutput(
    canvas,
    device,
    navigator.gpu.getPreferredCanvasFormat(),
    false,
    start,
  );
  const pattern = new HdrTestPattern(device);
  let pending: OutputRange | null = null;
  let dirty = true;

  const fit = (): void => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (w !== out.width || h !== out.height) {
      out.resize(w, h);
      dirty = true;
    }
  };

  const describe = (): void => {
    buttons.standard.setAttribute('aria-pressed', String(out.requestedRange === 'standard'));
    buttons.extended.setAttribute('aria-pressed', String(out.requestedRange === 'extended'));
    const refused = out.requestedRange === 'extended' && out.effectiveRange === 'standard';
    status.textContent = [
      `screen reports HDR   ${hdrQuery.matches ? 'yes' : 'no'}   (dynamic-range: high)`,
      `asked for            ${out.requestedRange}`,
      `canvas is            ${out.effectiveRange}${refused ? '   (this browser did not keep extended)' : ''}`,
      `canvas format        ${out.format}`,
    ].join('\n');
  };

  const frame = (): void => {
    // The switch happens here, between frames, never in the middle of one.
    if (pending !== null) {
      out.setOutputRange(pending);
      pending = null;
      dirty = true;
    }
    fit();
    if (dirty) {
      dirty = false;
      const encoder = device.createCommandEncoder();
      pattern.draw(encoder, out.current().createView(), out.format, out.effectiveRange);
      device.queue.submit([encoder.finish()]);
      describe();
    }
    requestAnimationFrame(frame);
  };

  const api: HdrWorkbench = {
    get requested() {
      return pending ?? out.requestedRange;
    },
    get effective() {
      return out.effectiveRange;
    },
    get format() {
      return out.format;
    },
    get screenIsHdr() {
      return hdrQuery.matches;
    },
    errors,
    set(range) {
      pending = range;
    },
    toggle() {
      pending = (pending ?? out.requestedRange) === 'extended' ? 'standard' : 'extended';
    },
  };

  buttons.standard.addEventListener('click', () => api.set('standard'));
  buttons.extended.addEventListener('click', () => api.set('extended'));
  addEventListener('keydown', (e) => {
    if (e.key === 'h' || e.key === 'H' || e.key === ' ') api.toggle();
  });
  // Dragging the window to another screen changes the answer: show it straight away.
  hdrQuery.addEventListener('change', () => {
    dirty = true;
  });
  (globalThis as { __wb?: HdrWorkbench }).__wb = api;
  requestAnimationFrame(frame);
  return api;
}
