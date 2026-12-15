// render-hdr-output (#4892): the canvas is configured exactly as before for `standard`,
// as a float Display P3 extended canvas for `extended`, and falls back when the browser
// does not keep the tone mapping mode. docs/design/42-hdr-sky.md.
import { flushObs, initObs, stopObs } from '@arcward/obs';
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

  it('acquireCurrent returns null after destroy', () => {
    const dev = {
      createTexture: () => ({ width: 8, height: 8, destroy() {} }),
    } as unknown as GPUDevice;
    const out = new TextureOutput(dev, 8, 8);
    expect(out.acquireCurrent()).not.toBeNull();
    out.destroy();
    expect(out.acquireCurrent()).toBeNull();
  });
});

describe('CanvasOutput swapchain lifetime guards (#6193)', () => {
  it('skips redundant canvas width/height writes on no-op resize and reconfigures if dropped', () => {
    let widthWrites = 0;
    let heightWrites = 0;
    let w = 1280;
    let h = 720;
    let configured: Config | null = null;
    let configureCalls = 0;
    const context = {
      configure(c: Config) {
        configureCalls++;
        configured = c;
      },
      unconfigure() {
        configured = null;
      },
      getConfiguration: () => configured,
      getCurrentTexture: () => ({ width: w, height: h, format: 'bgra8unorm' }),
    };
    const canvas = {
      get width() {
        return w;
      },
      set width(v: number) {
        widthWrites++;
        w = v;
      },
      get height() {
        return h;
      },
      set height(v: number) {
        heightWrites++;
        h = v;
      },
      getContext: () => context,
    } as unknown as OffscreenCanvas;

    const out = new CanvasOutput(canvas, device, 'bgra8unorm', false);
    expect(configureCalls).toBe(1);
    out.resize(1280, 720);
    expect(widthWrites).toBe(0);
    expect(heightWrites).toBe(0);
    expect(configureCalls).toBe(1);

    // Simulate Chromium dropping context configuration across an OffscreenCanvas resize.
    configured = null;
    out.resize(800, 600);
    expect(widthWrites).toBe(1);
    expect(heightWrites).toBe(1);
    expect(configureCalls).toBe(2);
    expect(out.acquireCurrent()).not.toBeNull();
  });

  it('acquireCurrent returns null for 0x0 canvas, invalid texture, throwing context, and post-destroy', () => {
    let w = 0;
    let h = 0;
    let configured: Config | null = null;
    let tex: { width?: number; height?: number } | null = { width: 100, height: 100 };
    let throwOnGet = false;
    const context = {
      configure(c: Config) {
        configured = c;
      },
      unconfigure() {
        configured = null;
      },
      getConfiguration: () => configured,
      getCurrentTexture() {
        if (throwOnGet) throw new DOMException('context lost', 'InvalidStateError');
        return tex;
      },
    };
    const canvas = {
      get width() {
        return w;
      },
      set width(v: number) {
        w = v;
      },
      get height() {
        return h;
      },
      set height(v: number) {
        h = v;
      },
      getContext: () => context,
    } as unknown as OffscreenCanvas;

    const out = new CanvasOutput(canvas, device, 'bgra8unorm', false);
    expect(out.acquireCurrent()).toBeNull();

    w = 1280;
    h = 720;
    tex = { width: 0, height: 720 };
    expect(out.acquireCurrent()).toBeNull();

    tex = { width: 1280, height: 720 };
    throwOnGet = true;
    expect(out.acquireCurrent()).toBeNull();

    throwOnGet = false;
    expect(out.acquireCurrent()).toBe(tex);

    out.destroy();
    expect(out.acquireCurrent()).toBeNull();
    out.resize(640, 480);
    expect(w).toBe(1280);
    expect(h).toBe(720);
  });

  it('reconfigures and rejects stale-extent swapchain textures across DPR resize (#6516)', () => {
    let w = 1297;
    let h = 582;
    let configured: Config | null = null;
    let configureCalls = 0;
    let tex: { width: number; height: number } = { width: 1297, height: 582 };
    const context = {
      configure(c: Config) {
        configureCalls++;
        configured = c;
      },
      unconfigure() {
        configured = null;
      },
      getConfiguration: () => configured,
      getCurrentTexture: () => tex,
    };
    const canvas = {
      get width() {
        return w;
      },
      set width(v: number) {
        w = v;
      },
      get height() {
        return h;
      },
      set height(v: number) {
        h = v;
      },
      getContext: () => context,
    } as unknown as OffscreenCanvas;

    const out = new CanvasOutput(canvas, device, 'bgra8unorm', false);
    expect(configureCalls).toBe(1);

    // Step DPR down (e.g. quality.scale 1.5 -> 0.8): canvas shrinks 1297x582 -> 798x358.
    out.resize(798, 358);
    expect(w).toBe(798);
    expect(h).toBe(358);
    expect(configureCalls).toBe(2);

    // Driver still hands back previous 1297x582 texture for one frame -> skip and resync.
    expect(out.acquireCurrent()).toBeNull();
    expect(configureCalls).toBe(3);

    // Next frame acquires a matching 798x358 swapchain texture.
    tex = { width: 798, height: 358 };
    expect(out.acquireCurrent()).toBe(tex);
  });

  it('guards post-resize frames, recovers on Invalid Texture, and drops overhead once settled (#6516)', async () => {
    const s = scopedCanvas(1297, 582);
    const out = new CanvasOutput(s.canvas, s.device, 'bgra8unorm', false);
    // The 2 post-configure frames after boot are guarded, then the guard costs nothing.
    expect(await s.frame(out, null)).toBe(true);
    expect(await s.frame(out, null)).toBe(true);
    expect(await s.frame(out, null)).toBe(false);
    expect(s.depth).toBe(0);

    // DPR resize arms the 3-frame transition guard; an Invalid Texture in it reconfigures once.
    s.resize(out, 798, 358);
    const beforeRecover = s.configureCalls;
    expect(await s.frame(out, INVALID_TEXTURE)).toBe(true);
    expect(s.configureCalls).toBe(beforeRecover + 1);

    // After the recovery frames pass cleanly, the guard returns to zero overhead.
    expect(await s.frame(out, null)).toBe(true);
    expect(await s.frame(out, null)).toBe(true);
    expect(await s.frame(out, null)).toBe(false);
    expect(s.depth).toBe(0);
  });

  it('closes a guard left open by a frame that never submitted, and on destroy (#6516)', async () => {
    const s = scopedCanvas(1297, 582);
    const out = new CanvasOutput(s.canvas, s.device, 'bgra8unorm', false);
    // A frame acquires (guard pushed) then bails out before submit: no endFrameGuard call.
    expect(out.acquireCurrent()).not.toBeNull();
    expect(s.depth).toBe(1);
    // The next acquire pops the stale scope before pushing its own: the stack never grows.
    expect(out.acquireCurrent()).not.toBeNull();
    expect(s.depth).toBe(1);
    out.destroy();
    expect(s.depth).toBe(0);
    expect(s.pushes).toBe(s.pops);
  });

  it('routes non-swapchain errors to obs.error without reconfiguring and bounds consecutive swapchain recoveries (#6516)', async () => {
    const records: Array<{ k: string; msg?: string }> = [];
    stopObs();
    initObs({
      thread: 'render',
      dev: true,
      port: {
        postMessage(batch: { records?: Array<{ k: string; msg?: string }> }) {
          if (batch.records) records.push(...batch.records);
        },
      } as unknown as MessagePort,
    });

    try {
      const s = scopedCanvas(1297, 582);
      const out = new CanvasOutput(s.canvas, s.device, 'bgra8unorm', false);

      // Non-swapchain validation error must surface through obs.error without reconfiguring.
      const beforeNonSwap = s.configureCalls;
      expect(
        await s.frame(out, 'Shader validation failed: binding 0 size mismatch in terrain pass'),
      ).toBe(true);
      expect(s.configureCalls).toBe(beforeNonSwap);
      flushObs();
      expect(
        records.some(
          (r) => r.k === 'error' && r.msg?.includes('binding 0 size mismatch in terrain pass'),
        ),
      ).toBe(true);

      // Repeated Invalid Texture recovers at most MAX_CONSECUTIVE_SWAPCHAIN_RECOVERIES (2) times.
      const beforeCap = s.configureCalls;
      expect(await s.frame(out, INVALID_TEXTURE)).toBe(true);
      expect(await s.frame(out, INVALID_TEXTURE)).toBe(true);
      expect(s.configureCalls).toBe(beforeCap + 2);

      // The 3rd consecutive failure exhausts the cap: no reconfigure, obs.error, guard disarmed.
      expect(await s.frame(out, INVALID_TEXTURE)).toBe(true);
      expect(s.configureCalls).toBe(beforeCap + 2);
      expect(await s.frame(out, null)).toBe(false);
      flushObs();
      expect(
        records.filter((r) => r.k === 'error' && r.msg?.includes('[Invalid Texture]')),
      ).toHaveLength(1);

      // A dimension-changing resize resets the recovery budget and re-arms the guard.
      s.resize(out, 798, 358);
      const afterResize = s.configureCalls;
      expect(await s.frame(out, INVALID_TEXTURE)).toBe(true);
      expect(s.configureCalls).toBe(afterResize + 1);
      // A clean guarded frame resets consecutive recoveries back to 0.
      expect(await s.frame(out, null)).toBe(true);
      expect(await s.frame(out, INVALID_TEXTURE)).toBe(true);
      expect(await s.frame(out, INVALID_TEXTURE)).toBe(true);
      expect(s.configureCalls).toBe(afterResize + 3);
      expect(s.depth).toBe(0);
    } finally {
      stopObs();
    }
  });
});

const INVALID_TEXTURE =
  '[Invalid Texture] is invalid due to a previous error. - While calling [Invalid Texture].CreateView([TextureViewDescriptor]).';

/** A resizable fake canvas whose device keeps a real error-scope stack (#6516). */
function scopedCanvas(width: number, height: number) {
  let w = width;
  let h = height;
  let configured: Config | null = null;
  let configureCalls = 0;
  let pushes = 0;
  let pops = 0;
  const scopes: Array<GPUError | null> = [];
  const context = {
    configure(c: Config) {
      configureCalls++;
      configured = c;
    },
    unconfigure() {
      configured = null;
    },
    getConfiguration: () => configured,
    getCurrentTexture: () => ({ width: w, height: h }),
  };
  const canvas = {
    get width() {
      return w;
    },
    set width(v: number) {
      w = v;
    },
    get height() {
      return h;
    },
    set height(v: number) {
      h = v;
    },
    getContext: () => context,
  } as unknown as OffscreenCanvas;
  const device = {
    label: 'scoped-fake',
    pushErrorScope() {
      pushes++;
      scopes.push(null);
    },
    async popErrorScope() {
      pops++;
      return scopes.pop() ?? null;
    },
  } as unknown as GPUDevice;
  return {
    canvas,
    device,
    get configureCalls() {
      return configureCalls;
    },
    get depth() {
      return scopes.length;
    },
    get pushes() {
      return pushes;
    },
    get pops() {
      return pops;
    },
    resize(out: CanvasOutput, nextW: number, nextH: number) {
      out.resize(nextW, nextH);
    },
    /**
     * One frame: acquire, optionally raise a validation error while encoding, submit (close the
     * guard) and let the pop settle. Returns whether the frame ran inside a guard.
     */
    async frame(out: CanvasOutput, error: string | null): Promise<boolean> {
      const before = pushes;
      if (!out.acquireCurrent()) throw new Error('expected a drawable texture');
      const guarded = pushes > before;
      if (error && guarded) scopes[scopes.length - 1] = { message: error } as GPUError;
      out.endFrameGuard();
      await Promise.resolve();
      await Promise.resolve();
      return guarded;
    },
  };
}
