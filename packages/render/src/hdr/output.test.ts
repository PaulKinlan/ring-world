// render-hdr-output (#4892): the canvas is configured exactly as before for `standard`,
// as a float Display P3 extended canvas for `extended`, and falls back when the browser
// does not keep the tone mapping mode. docs/design/42-hdr-sky.md.
import { describe, expect, it } from 'vitest';
import { CanvasOutput, TextureOutput } from '../frame/output.ts';
import { EXTENDED_CANVAS_FORMAT } from './canvas-config.ts';

type Config = Record<string, unknown>;

interface FakeOptions {
  /** What getConfiguration() reports: 'keep' echoes the call, 'drop' removes toneMapping, 'none' has no method. */
  readBack?: 'keep' | 'drop' | 'none';
  /** configure() throws for this format. */
  rejectFormat?: string;
}

function fakeCanvas(opts: FakeOptions = {}) {
  const calls: Config[] = [];
  let current: Config | null = null;
  let unconfigured = 0;
  const context: Record<string, unknown> = {
    configure(c: Config) {
      calls.push(c);
      if (opts.rejectFormat !== undefined && c.format === opts.rejectFormat) {
        throw new TypeError(`unsupported context format ${String(c.format)}`);
      }
      current = c;
    },
    unconfigure() {
      unconfigured++;
      current = null;
    },
    getCurrentTexture: () => ({ format: current?.format }),
  };
  if (opts.readBack !== 'none') {
    context.getConfiguration = () => {
      if (!current) return null;
      const copy = { ...current };
      if (opts.readBack === 'drop') delete copy.toneMapping;
      return copy;
    };
  }
  const canvas = { width: 4, height: 4, getContext: () => context };
  return {
    canvas: canvas as unknown as OffscreenCanvas,
    calls,
    get unconfigured() {
      return unconfigured;
    },
  };
}

const device = { label: 'fake' } as unknown as GPUDevice;
const RENDER_ATTACHMENT = 0x10;
const COPY_SRC = 0x01;

describe('CanvasOutput, standard range', () => {
  it('makes the same configure call as before this task, key for key', () => {
    const f = fakeCanvas();
    const out = new CanvasOutput(f.canvas, device, 'bgra8unorm', false);
    expect(f.calls).toHaveLength(1);
    // Exactly today's object: no colorSpace, no toneMapping, nothing new.
    expect(f.calls[0]).toStrictEqual({
      device,
      format: 'bgra8unorm',
      alphaMode: 'opaque',
      usage: RENDER_ATTACHMENT,
    });
    expect(Object.keys(f.calls[0] as Config)).toEqual(['device', 'format', 'alphaMode', 'usage']);
    expect(out.format).toBe('bgra8unorm');
    expect(out.effectiveRange).toBe('standard');
  });

  it('is identical when standard is asked for by name, and keeps the readable usage', () => {
    const a = fakeCanvas();
    new CanvasOutput(a.canvas, device, 'rgba8unorm', true);
    const b = fakeCanvas();
    new CanvasOutput(b.canvas, device, 'rgba8unorm', true, 'standard');
    expect(b.calls).toStrictEqual(a.calls);
    expect(a.calls[0]?.usage).toBe(RENDER_ATTACHMENT | COPY_SRC);
  });
});

describe('CanvasOutput, extended range', () => {
  it('configures a 16-bit float, Display P3, extended tone mapping canvas', () => {
    const f = fakeCanvas();
    const out = new CanvasOutput(f.canvas, device, 'bgra8unorm', false, 'extended');
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toStrictEqual({
      device,
      format: 'rgba16float',
      alphaMode: 'opaque',
      usage: RENDER_ATTACHMENT,
      colorSpace: 'display-p3',
      toneMapping: { mode: 'extended' },
    });
    expect(EXTENDED_CANVAS_FORMAT).toBe('rgba16float');
    expect(out.format).toBe('rgba16float');
    expect(out.effectiveRange).toBe('extended');
    expect(out.requestedRange).toBe('extended');
  });

  it('falls back to the standard canvas when the browser drops toneMapping', () => {
    const f = fakeCanvas({ readBack: 'drop' });
    const out = new CanvasOutput(f.canvas, device, 'bgra8unorm', false, 'extended');
    expect(out.effectiveRange).toBe('standard');
    expect(out.requestedRange).toBe('extended');
    expect(out.format).toBe('bgra8unorm');
    // The last call is today's configuration.
    expect(f.calls.at(-1)).toStrictEqual({
      device,
      format: 'bgra8unorm',
      alphaMode: 'opaque',
      usage: RENDER_ATTACHMENT,
    });
  });

  it('falls back when there is no getConfiguration to read back with', () => {
    const f = fakeCanvas({ readBack: 'none' });
    const out = new CanvasOutput(f.canvas, device, 'bgra8unorm', false, 'extended');
    expect(out.effectiveRange).toBe('standard');
    expect(out.format).toBe('bgra8unorm');
  });

  it('falls back when configure refuses the float format', () => {
    const f = fakeCanvas({ rejectFormat: 'rgba16float' });
    const out = new CanvasOutput(f.canvas, device, 'bgra8unorm', false, 'extended');
    expect(out.effectiveRange).toBe('standard');
    expect(out.format).toBe('bgra8unorm');
  });
});

describe('CanvasOutput.setOutputRange', () => {
  it('reconfigures only when the range changes, and says whether the format changed', () => {
    const f = fakeCanvas();
    const out = new CanvasOutput(f.canvas, device, 'bgra8unorm', false);
    expect(out.setOutputRange('standard')).toBe(false);
    expect(f.calls).toHaveLength(1);

    expect(out.setOutputRange('extended')).toBe(true);
    expect(out.effectiveRange).toBe('extended');
    expect(out.format).toBe('rgba16float');
    expect(f.calls).toHaveLength(2);

    expect(out.setOutputRange('extended')).toBe(false);
    expect(f.calls).toHaveLength(2);

    expect(out.setOutputRange('standard')).toBe(true);
    expect(out.effectiveRange).toBe('standard');
    expect(out.format).toBe('bgra8unorm');
    expect(f.calls.at(-1)).toStrictEqual(f.calls[0]);
  });

  it('does not ask again on every call when the browser cannot do extended', () => {
    const f = fakeCanvas({ readBack: 'drop' });
    const out = new CanvasOutput(f.canvas, device, 'bgra8unorm', false);
    expect(out.setOutputRange('extended')).toBe(false);
    const n = f.calls.length;
    expect(out.setOutputRange('extended')).toBe(false);
    expect(f.calls).toHaveLength(n);
    expect(out.effectiveRange).toBe('standard');
  });

  it('survives ten switches back and forth', () => {
    const f = fakeCanvas();
    const out = new CanvasOutput(f.canvas, device, 'bgra8unorm', false);
    for (let i = 0; i < 10; i++) {
      const range = i % 2 === 0 ? 'extended' : 'standard';
      expect(out.setOutputRange(range)).toBe(true);
      expect(out.effectiveRange).toBe(range);
    }
    expect(f.calls).toHaveLength(11);
  });
});

describe('TextureOutput', () => {
  it('is always standard: tests and benches never change', () => {
    const made: GPUTextureDescriptor[] = [];
    const dev = {
      createTexture(d: GPUTextureDescriptor) {
        made.push(d);
        return { width: 8, height: 8, destroy() {} };
      },
    } as unknown as GPUDevice;
    const out = new TextureOutput(dev, 8, 8);
    out.current();
    expect(out.format).toBe('rgba8unorm');
    expect(out.effectiveRange).toBe('standard');
    expect(made[0]?.format).toBe('rgba8unorm');
    expect('setOutputRange' in out).toBe(false);
  });
});
