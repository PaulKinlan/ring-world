// render-hdr-tonemap (#4893) on a WebGPU device: the standard picture does not change by
// one byte, the gain only touches highlights, never exceeds the headroom, keeps hue, is 1
// while a flash is limited, and eases off when a tenth of the frame is boosted.
import {
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  LIGHT_BLOCK_FLOATS,
  type OutputRange,
  writeFrameUniforms,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../device/device.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { FakeView } from '../frame/testing.ts';
import { decodeExtended, encodeExtended } from '../hdr/encode.ts';
import { skyPresetById } from '../sky/presets.ts';
import createWeatherPass, { type WeatherPass } from '../weather/pass.ts';
import { createPostPass } from './pass.ts';
import {
  DEFAULT_POST_DIALS,
  evaluateTonemapCpu,
  type PostArtDials,
  PostToneMapStage,
  packTonemapParams,
  TONEMAP_PARAMS_FLOATS,
} from './tonemap.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

const W = 64;
const H = 4;
const DIALS: PostArtDials = {
  ...DEFAULT_POST_DIALS,
  autoExposure: false,
  manualExposure: 1,
  grain: 0,
  bloom: 0,
  vignette: 0,
};

/** Row 0 and 1: grey from 4 stops under to 8 stops over white. Rows 2 and 3: the same in orange. */
function scene(x: number, y: number): [number, number, number] {
  const v = 2 ** (-4 + (12 * x) / (W - 1));
  return y < 2 ? [v, v, v] : [v, v * 0.5, v * 0.1];
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
function toHalf(val: number): number {
  f32[0] = val;
  const bits = u32[0] as number;
  const sign = (bits >>> 16) & 0x8000;
  const exp = ((bits >>> 23) & 0xff) - 127 + 15;
  let mant = bits & 0x007fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - exp);
    return sign | ((mant + 0x00001000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7bff;
  return sign | (exp << 10) | ((mant + 0x00001000) >>> 13);
}
function fromHalf(h: number): number {
  const sign = (h & 0x8000) !== 0 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const frac = h & 0x03ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

function sceneTexture(
  device: GPUDevice,
  w: number,
  h: number,
  fill: (x: number, y: number) => readonly [number, number, number],
): GPUTexture {
  const bytesPerRow = Math.ceil((w * 8) / 256) * 256;
  const data = new Uint16Array((bytesPerRow / 2) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fill(x, y);
      const o = (y * bytesPerRow) / 2 + x * 4;
      data[o] = toHalf(r);
      data[o + 1] = toHalf(g);
      data[o + 2] = toHalf(b);
      data[o + 3] = toHalf(1);
    }
  }
  const tex = device.createTexture({
    size: { width: w, height: h },
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: tex }, data, { bytesPerRow }, { width: w, height: h });
  cleanups.push(() => tex.destroy());
  return tex;
}

function frameUniforms(device: GPUDevice, w: number, h: number, hdrHeadroom?: number): GPUBuffer {
  const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const data = new Float32Array(FRAME_UNIFORM_FLOATS);
  writeFrameUniforms(
    {
      viewProj: id,
      invViewProj: id,
      originToCamera: [0, 0, 0, 2],
      ring: [1e8, 2e7, 3.5e5, 1],
      cameraRing: [0, 0, 2, 0],
      // The star is behind the camera and tiny, so the exposure meter excludes nothing.
      sunDir: [0, 0, -1, 1],
      sunColor: [1, 0.882, 0.828, 0.001],
      light: new Float32Array(LIGHT_BLOCK_FLOATS),
      viewport: [w, h, 1 / w, 1 / h],
      time: [0, 0.25, 0, 1],
      ...(hdrHeadroom === undefined ? {} : { hdrHeadroom }),
    },
    data,
  );
  const buf = device.createBuffer({
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buf, 0, data);
  cleanups.push(() => buf.destroy());
  return buf;
}

function target(device: GPUDevice, w: number, h: number, format: GPUTextureFormat): GPUTexture {
  const tex = device.createTexture({
    size: { width: w, height: h },
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  cleanups.push(() => tex.destroy());
  return tex;
}

async function readBytes(
  device: GPUDevice,
  texture: GPUTexture,
  bpp: number,
): Promise<ArrayBuffer> {
  const { width, height } = texture;
  const bytesPerRow = Math.ceil((width * bpp) / 256) * 256;
  const buf = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: buf, bytesPerRow }, { width, height });
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(buf.getMappedRange());
  const out = new Uint8Array(width * height * bpp);
  for (let y = 0; y < height; y++) {
    out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + width * bpp), y * width * bpp);
  }
  buf.unmap();
  buf.destroy();
  return out.buffer;
}
const readRgba8 = async (d: GPUDevice, t: GPUTexture) => new Uint8Array(await readBytes(d, t, 4));
async function readFloat(d: GPUDevice, t: GPUTexture): Promise<(x: number, y: number) => number[]> {
  const px = new Uint16Array(await readBytes(d, t, 8));
  return (x, y) => {
    const o = (y * t.width + x) * 4;
    return [fromHalf(px[o] ?? 0), fromHalf(px[o + 1] ?? 0), fromHalf(px[o + 2] ?? 0)];
  };
}

async function setup() {
  const gpu = await createGpu();
  const { device } = gpu;
  cleanups.push(() => device.destroy());
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (e) => {
    errors.push((e as GPUUncapturedErrorEvent).error.message);
  });
  return { device, errors };
}

describe('HDR gain: the standard picture is untouched', () => {
  it('matches today byte for byte with the gain compiled in and H = 1, H = 0 or limit = 0', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const { device, errors } = await setup();
    const src = sceneTexture(device, W, H, scene);
    const stage = new PostToneMapStage(device);
    cleanups.push(() => stage.destroy());
    const state = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(state, 0, new Float32Array([1, 1, 0, 0]));
    cleanups.push(() => state.destroy());

    const run = async (opts: { force: boolean; headroom?: number; limit: number }) => {
      const out = target(device, W, H, 'rgba8unorm');
      const params = new Float32Array(TONEMAP_PARAMS_FLOATS);
      packTonemapParams(params, {
        dials: DIALS,
        whiteBalance: [1, 1, 1],
        grainSeed: 0,
        hdrLimit: opts.limit,
      });
      const enc = device.createCommandEncoder();
      stage.encode(enc, {
        frameUniforms: frameUniforms(device, W, H, opts.headroom),
        sceneView: src.createView(),
        bloomView: src.createView(),
        exposureStateBuffer: state,
        outputView: out.createView(),
        outputFormat: 'rgba8unorm',
        forceHdrGain: opts.force,
        params,
      });
      device.queue.submit([enc.finish()]);
      return readRgba8(device, out);
    };

    const today = await run({ force: false, limit: 0 });
    // Not a blank frame: dark on the left, white on the right.
    expect(today[0]).toBeLessThan(80);
    expect(today[(W - 1) * 4]).toBeGreaterThan(250);

    const same = [
      await run({ force: true, headroom: 1, limit: 1 }),
      await run({ force: true, headroom: 0, limit: 1 }),
      await run({ force: true, limit: 1 }), // an old writer: the lane is left at 0
      await run({ force: true, headroom: 2.5, limit: 0 }),
      await run({ force: false, headroom: 4, limit: 1 }), // the override is off: dial ignored
    ];
    for (const [i, frame] of same.entries()) {
      let diff = 0;
      for (let k = 0; k < today.length; k++) if (frame[k] !== today[k]) diff++;
      expect(diff, `variant ${i}`).toBe(0);
    }

    // With the gain really on (H = 2.5), only pixels more than one stop over white may
    // change, and they only get brighter.
    const on = await run({ force: true, headroom: 2.5, limit: 1 });
    for (let x = 0; x < W; x++) {
      const stops = -4 + (12 * x) / (W - 1);
      for (let c = 0; c < 3; c++) {
        const a = today[x * 4 + c] as number;
        const b = on[x * 4 + c] as number;
        // 1.1 is the pre-curve scale: scene white times 1.1 is what the gain measures.
        if (stops + Math.log2(1.1) < 0.9) expect(b, `x=${x} c=${c}`).toBe(a);
        expect(b).toBeGreaterThanOrEqual(a);
      }
    }
    expect(errors).toEqual([]);
  });
});

describe('HDR gain on an extended output', () => {
  async function extendedFrames(opts: {
    headroom: number;
    flash?: boolean;
    frames?: number;
  }): Promise<{ at: (x: number, y: number) => number[]; limit: number; errors: string[] }> {
    const { device, errors } = await setup();
    const src = sceneTexture(device, W, H, scene);
    const out = target(device, W, H, 'rgba16float');
    const buf = frameUniforms(device, W, H, opts.headroom);
    const pass = createPostPass();
    await pass.init(device, skyPresetById('tuned').spec);
    cleanups.push(() => pass.destroy());
    pass.setDials(DIALS);
    if (opts.flash) pass.setFlashActive(true);
    // The limit fades in at 1 per second, 0.1 s a frame at most: 12 frames reach 1.
    for (let i = 0; i < (opts.frames ?? 12); i++) {
      const enc = device.createCommandEncoder();
      pass.encodePost({
        encoder: enc,
        frameUniforms: buf,
        sourceView: src.createView(),
        sourceWidth: W,
        sourceHeight: H,
        outputView: out.createView(),
        outputTexture: out,
        outputFormat: 'rgba16float',
        outputRange: 'extended' satisfies OutputRange,
        quality: 'high',
        frameIndex: i,
        dtS: 0.1,
      });
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    }
    return { at: await readFloat(device, out), limit: pass.hdrLimit, errors };
  }

  it('matches the CPU reference, lifts only highlights and never passes the headroom', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const HEADROOM = 2.5;
    const on = await extendedFrames({ headroom: HEADROOM });
    const off = await extendedFrames({ headroom: 1 });
    expect(on.limit).toBeCloseTo(1, 5);

    let peak = 0;
    for (const y of [0, 2]) {
      for (let x = 0; x < W; x++) {
        const hdr = scene(x, y);
        const uv: [number, number] = [(x + 0.5) / W, (y + 0.5) / H];
        const want = evaluateTonemapCpu({
          hdr,
          bloom: hdr,
          exposure: 1,
          dials: DIALS,
          whiteBalance: [1, 1, 1],
          uv,
          extended: true,
          hdrHeadroom: HEADROOM,
          hdrLimit: 1,
        });
        const wantOff = evaluateTonemapCpu({
          hdr,
          bloom: hdr,
          exposure: 1,
          dials: DIALS,
          whiteBalance: [1, 1, 1],
          uv,
          extended: true,
        });
        const got = on.at(x, y);
        const gotOff = off.at(x, y);
        for (let c = 0; c < 3; c++) {
          expect(got[c], `on x=${x} y=${y} c=${c}`).toBeCloseTo(want[c] as number, 1.5);
          expect(gotOff[c], `off x=${x} y=${y} c=${c}`).toBeCloseTo(wantOff[c] as number, 1.5);
          // H = 1 never leaves the standard range.
          expect(gotOff[c]).toBeLessThanOrEqual(1.002);
          // The gain in linear light is between 1 and H.
          const base = decodeExtended(gotOff[c] as number);
          if (base > 0.02) {
            const gain = decodeExtended(got[c] as number) / base;
            expect(gain).toBeGreaterThan(0.97);
            expect(gain).toBeLessThan(HEADROOM * 1.03);
          }
          peak = Math.max(peak, got[c] as number);
        }
        // Up to one stop over white nothing changes at all.
        const stops = -4 + (12 * x) / (W - 1) + Math.log2(1.1);
        if (y === 0 && stops < 0.9) {
          for (let c = 0; c < 3; c++) expect(got[c]).toBeCloseTo(gotOff[c] as number, 3);
        }
      }
    }
    // The brightest grey reaches the headroom: 2.5 times white is written as 1.49.
    expect(peak).toBeGreaterThan(encodeExtended(HEADROOM) - 0.03);
    expect(peak).toBeLessThan(encodeExtended(HEADROOM) + 0.03);

    // Hue: on the orange rows every channel is multiplied by the same gain.
    for (const x of [W - 1, W - 6, W - 12]) {
      const a = on.at(x, 2).map(decodeExtended);
      const b = off.at(x, 2).map(decodeExtended);
      const gains = [0, 1, 2]
        .filter((c) => (b[c] as number) > 0.05)
        .map((c) => (a[c] as number) / (b[c] as number));
      expect(gains.length).toBeGreaterThanOrEqual(2);
      expect(Math.max(...gains) - Math.min(...gains)).toBeLessThan(0.06);
    }
    expect(on.errors).toEqual([]);
    expect(off.errors).toEqual([]);
  });

  it('is exactly the H = 1 picture while the flash limiter is active', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const flash = await extendedFrames({ headroom: 4, flash: true });
    const off = await extendedFrames({ headroom: 1 });
    expect(flash.limit).toBe(0);
    for (let x = 0; x < W; x++) {
      const a = flash.at(x, 0);
      const b = off.at(x, 0);
      for (let c = 0; c < 3; c++) expect(a[c]).toBe(b[c]);
    }
  });

  it('starts from no gain, so switching HDR on never pops', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const first = await extendedFrames({ headroom: 4, frames: 1 });
    expect(first.limit).toBeGreaterThan(0);
    expect(first.limit).toBeLessThanOrEqual(0.1 + 1e-6);
  });

  it('drops HDR highlight gain to 1 when WeatherPass renders a lightning flash (#5000)', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const { device, errors } = await setup();
    const ring = {
      ...skyPresetById('tuned').spec,
      atmosphere: { density: 1, tintRGB: [0.6, 0.75, 1] as const, haze: 0.1 },
    };
    const HEADROOM = 3;
    const bytesPerRow = Math.ceil((W * 8) / 256) * 256;
    const sceneBytes = new Uint16Array((bytesPerRow / 2) * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const [r, g, b] = scene(x, y);
        const o = (y * bytesPerRow) / 2 + x * 4;
        sceneBytes[o] = toHalf(r);
        sceneBytes[o + 1] = toHalf(g);
        sceneBytes[o + 2] = toHalf(b);
        sceneBytes[o + 3] = toHalf(1);
      }
    }
    const workColor = device.createTexture({
      size: { width: W, height: H },
      format: 'rgba16float',
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST,
    });
    cleanups.push(() => workColor.destroy());
    const depth = device.createTexture({
      size: { width: W, height: H },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    cleanups.push(() => depth.destroy());
    const out = target(device, W, H, 'rgba16float');
    const outOff = target(device, W, H, 'rgba16float');
    const buf = frameUniforms(device, W, H, HEADROOM);
    const bufOff = frameUniforms(device, W, H, 1);

    const weather = createWeatherPass() as WeatherPass;
    const post = createPostPass();
    await weather.init(device, ring);
    await post.init(device, ring);
    cleanups.push(() => weather.destroy());
    cleanups.push(() => post.destroy());
    post.setDials(DIALS);

    const offPost = createPostPass();
    await offPost.init(device, ring);
    cleanups.push(() => offPost.destroy());
    offPost.setDials(DIALS);

    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 25, yaw: 0, pitch: 0.2, fovRad: 1.1, timeS: 10 }, true);

    const runStep = async (frameSeq: number, lightningFlash: number) => {
      weather.setDebugOverride({
        precipKind: 'rain',
        precipRate: 0.9,
        wetSurface: 0.5,
        lightningFlash,
      });
      device.queue.writeTexture(
        { texture: workColor },
        sceneBytes,
        { bytesPerRow },
        { width: W, height: H },
      );
      const enc = device.createCommandEncoder();
      // Clear depth to far plane (0) once so sky lightning sees !hasSolid cleanly.
      enc
        .beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: {
            view: depth.createView(),
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        .end();
      const ctx: HifiFrameContext = {
        device,
        encoder: enc,
        colorView: workColor.createView(),
        depthView: depth.createView(),
        frameUniforms: buf,
        view: view as unknown as FrameContext['view'],
        origin: { absS: 0, u: 0, h: 25 },
        ring,
        timeS: 10 + frameSeq * 0.1,
        dtS: 0.1,
        quality: 'high',
        width: W,
        height: H,
        frameSeq,
        passes: [weather, post],
        outputView: out.createView(),
        outputTexture: out,
        outputFormat: 'rgba16float',
        outputRange: 'extended' satisfies OutputRange,
      };
      weather.encode(ctx);
      post.encode(ctx as never);

      // Matching post pass with H=1 on the exact same post-weather HDR color target.
      offPost.encodePost({
        encoder: enc,
        frameUniforms: bufOff,
        sourceView: workColor.createView(),
        sourceWidth: W,
        sourceHeight: H,
        outputView: outOff.createView(),
        outputTexture: outOff,
        outputFormat: 'rgba16float',
        outputRange: 'extended' satisfies OutputRange,
        quality: 'high',
        frameIndex: frameSeq,
        dtS: 0.1,
      });

      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    };

    // 1. Calm storm-free warm-up builds full HDR highlight headroom.
    for (let i = 0; i < 12; i++) {
      await runStep(i, 0);
    }
    expect(post.hdrLimit).toBeGreaterThan(0.95);
    const calmAt = await readFloat(device, out);
    const calmOffAt = await readFloat(device, outOff);
    expect(calmAt(W - 1, 0)[0] ?? 0).toBeGreaterThan((calmOffAt(W - 1, 0)[0] ?? 0) + 0.3);

    // 2. WeatherPass lightning flash triggers PostPass.setFlashActive(true) -> HDR gain === 1.
    await runStep(12, 0.14);
    expect(post.hdrLimit).toBe(0);
    const flashAt = await readFloat(device, out);
    const flashOffAt = await readFloat(device, outOff);
    for (let x = 0; x < W; x++) {
      const a = flashAt(x, 0);
      const b = flashOffAt(x, 0);
      for (let c = 0; c < 3; c++) expect(a[c]).toBe(b[c]);
    }

    // 3. Returning to calm clears PostPass.setFlashActive(false) so headroom recovers cleanly.
    await runStep(13, 0);
    expect(post.hdrLimit).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });
});

describe('HDR area limit, from the real exposure histogram', () => {
  async function limitAfter(brightShare: number): Promise<number> {
    const { device } = await setup();
    const w = 64;
    const h = 64;
    const brightRows = Math.round(h * brightShare);
    const src = sceneTexture(device, w, h, (_x, y) =>
      y < brightRows ? [400, 400, 400] : [0.2, 0.2, 0.2],
    );
    const out = target(device, w, h, 'rgba16float');
    const buf = frameUniforms(device, w, h, 2.5);
    const pass = createPostPass();
    await pass.init(device, skyPresetById('tuned').spec);
    cleanups.push(() => pass.destroy());
    pass.setDials({ ...DIALS, autoExposure: true });
    for (let i = 0; i < 60; i++) {
      const enc = device.createCommandEncoder();
      pass.encodePost({
        encoder: enc,
        frameUniforms: buf,
        sourceView: src.createView(),
        sourceWidth: w,
        sourceHeight: h,
        outputView: out.createView(),
        outputTexture: out,
        outputFormat: 'rgba16float',
        outputRange: 'extended',
        quality: 'high',
        frameIndex: i,
        dtS: 0.05,
      });
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
      // Let the non-blocking histogram read-back land.
      await new Promise((r) => setTimeout(r, 0));
    }
    return pass.hdrLimit;
  }

  it('keeps full headroom for a small highlight and gives it up when a sixth of the frame is boosted', async (t) => {
    if (!(await navigator.gpu?.requestAdapter())) return t.skip();
    const small = await limitAfter(1 / 32); // 3% of the frame
    const large = await limitAfter(1 / 6); // 17% of the frame
    console.log(
      `[hdr] area limit: 3% bright -> ${small.toFixed(3)}, 17% bright -> ${large.toFixed(3)}`,
    );
    expect(small).toBeGreaterThan(0.95);
    expect(large).toBeLessThan(0.05);
  });
});
