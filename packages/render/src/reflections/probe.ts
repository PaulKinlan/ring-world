// Octahedral sky-and-arch HDR reflection probe (`256×256`, 5 roughness mip levels:
// `rg11b10ufloat` `4 B/px` on `texture-formats-tier1` GPUs, `rgba16float` `8 B/px` fallback).
// Reuses `SKY_ATMOS_WGSL` and `OCTAHEDRAL_WGSL` so reflections share the sky pass's atmosphere
// model. Rebuilt only when ring geometry, star direction, irradiance, warmth, or arch brightness
// change beyond tight tolerances.
import type { Rgb, RingSpec } from '@arcward/core';
import atmosCommonWgsl from '../atmosphere-hifi/common.wgsl?raw';
import {
  type HdrRgbStorageFormat,
  MAX_RG11B10_FLOAT,
  selectHdrRgbStorageFormat,
} from '../device/capabilities.ts';
import { featureLevelOf } from '../device/device.ts';
import { SKY_ATMOS_WGSL, skyVerticalTau } from '../sky/atmosphere.ts';
import { ringAirThicknessM } from '../sky/geometry.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import { OCTAHEDRAL_WGSL } from '../wgsl/octahedral.ts';
import probeBodyWgsl from './probe.wgsl?raw';

export const PROBE_SIZE = 256;
export const PROBE_MIPS = 5;
export const DEFAULT_ARCH_BRIGHTNESS = 1.0;

const PROBE_FALLBACK_FORMAT: HdrRgbStorageFormat = 'rgba16float';
const PROBE_WG_SIZE = 8;
const PROBE_PARAMS_FLOATS = 32; // 8 vec4<f32>
const PROBE_PARAMS_BYTES = PROBE_PARAMS_FLOATS * 4; // 128
const SUN_DIR_COS_TOLERANCE = Math.cos(0.004); // ~0.23 deg

export const PROBE_WGSL = composeWgsl(
  OCTAHEDRAL_WGSL,
  SKY_ATMOS_WGSL,
  atmosCommonWgsl,
  probeBodyWgsl,
);

const PROBE_STORAGE_DECL = 'var dstMip: texture_storage_2d<rgba16float, write>;';

/**
 * Builds the octahedral probe bake + roughness prefilter WGSL for `storageFormat`
 * (`rg11b10ufloat` clamps to `64512.0` so the 10-bit blue channel never rounds to `+Inf`).
 */
export function buildProbeWgsl(storageFormat: HdrRgbStorageFormat = 'rgba16float'): string {
  if (storageFormat !== 'rg11b10ufloat') return PROBE_WGSL;
  if (!PROBE_WGSL.includes(PROBE_STORAGE_DECL) || !PROBE_WGSL.includes('65504.0')) {
    throw new Error('probe.wgsl storage format anchor not found');
  }
  return PROBE_WGSL.replace(
    PROBE_STORAGE_DECL,
    'var dstMip: texture_storage_2d<rg11b10ufloat, write>;',
  ).replaceAll('65504.0', MAX_RG11B10_FLOAT.toFixed(1));
}

export interface ProbeLightState {
  readonly ring: RingSpec;
  readonly sunDir: readonly [number, number, number];
  readonly sunColor: Rgb;
  readonly skyLight: number;
  readonly warmth: number;
  readonly archBrightness: number;
  /** Star disc visibility in `[0, 1]` (defaults to `1` when omitted for compatibility). */
  readonly sunVisible?: number;
  readonly groundAlbedo?: Rgb;
}

export interface RingArchHit {
  readonly kind: 'sky' | 'arch' | 'wall';
  readonly distOverR: number;
  readonly uOverHalfWidth: number;
}

function finiteOr(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

function clamp(x: number, lo: number, hi: number, fallback = lo): number {
  if (!Number.isFinite(x)) return fallback;
  return Math.min(hi, Math.max(lo, x));
}

/** Maps perceptual roughness in `[0, 1]` to a continuous octahedral probe mip level. */
export function roughnessToProbeMip(roughness: number, mips: number = PROBE_MIPS): number {
  const safeMips = Number.isFinite(mips) ? Math.max(1, mips) : PROBE_MIPS;
  return clamp(roughness, 0, 1, 0) * Math.max(safeMips - 1, 0);
}

/** Pure TypeScript mirror of `octWrapUv` in `probe.wgsl` (seamless edge wrapping). */
export function octWrapUv(uIn: number, vIn: number): [number, number] {
  if (!Number.isFinite(uIn) || !Number.isFinite(vIn)) return [0.5, 0.5];
  let u = uIn;
  let v = vIn;
  if (u < 0) {
    u = -u;
    v = 1 - v;
  } else if (u > 1) {
    u = 2 - u;
    v = 1 - v;
  }
  if (v < 0) {
    v = -v;
    u = 1 - u;
  } else if (v > 1) {
    v = 2 - v;
    u = 1 - u;
  }
  return [clamp(u, 0, 1), clamp(v, 0, 1)];
}

/** Returns true when the probe must be re-baked to reflect updated ring or star lighting. */
export function probeLightChanged(prev: ProbeLightState | null, next: ProbeLightState): boolean {
  if (!prev) return true;
  const pr = prev.ring;
  const nr = next.ring;
  if (
    pr.gen !== nr.gen ||
    pr.seed !== nr.seed ||
    pr.radiusM !== nr.radiusM ||
    pr.widthM !== nr.widthM ||
    pr.rimWallHeightM !== nr.rimWallHeightM ||
    pr.oceanFraction !== nr.oceanFraction ||
    !(Math.abs(skyVerticalTau(pr) - skyVerticalTau(nr)) <= 1e-4)
  ) {
    return true;
  }
  const pLen = Math.max(Math.hypot(prev.sunDir[0], prev.sunDir[1], prev.sunDir[2]), 1e-6);
  const nLen = Math.max(Math.hypot(next.sunDir[0], next.sunDir[1], next.sunDir[2]), 1e-6);
  const dot =
    (prev.sunDir[0] * next.sunDir[0] +
      prev.sunDir[1] * next.sunDir[1] +
      prev.sunDir[2] * next.sunDir[2]) /
    (pLen * nLen);
  if (!(dot >= SUN_DIR_COS_TOLERANCE)) return true;
  if (!(Math.abs(prev.skyLight - next.skyLight) <= Math.max(0.01, prev.skyLight * 0.01))) {
    return true;
  }
  if (!(Math.abs(prev.warmth - next.warmth) <= 0.01)) return true;
  if (!(Math.abs(prev.archBrightness - next.archBrightness) <= 0.01)) return true;
  const prevSunVis = prev.sunVisible === undefined ? 1 : prev.sunVisible;
  const nextSunVis = next.sunVisible === undefined ? 1 : next.sunVisible;
  if (!(Math.abs(prevSunVis - nextSunVis) <= 0.01)) return true;
  for (let i = 0; i < 3; i++) {
    if (!(Math.abs((prev.sunColor[i] ?? 0) - (next.sunColor[i] ?? 0)) <= 0.005)) return true;
    if (!(Math.abs((pr.atmosphere.tintRGB[i] ?? 0) - (nr.atmosphere.tintRGB[i] ?? 0)) <= 0.005)) {
      return true;
    }
  }
  return false;
}

/** Cancellation-free ray-cylinder arch/wall test mirroring `evalBeyondSky` in `probe.wgsl`. */
export function intersectRingArchCpu(
  dir: readonly [number, number, number],
  camUM: number,
  camHM: number,
  ring: RingSpec,
): RingArchHit {
  if (
    !Number.isFinite(dir[0]) ||
    !Number.isFinite(dir[1]) ||
    !Number.isFinite(dir[2]) ||
    !Number.isFinite(camUM) ||
    !Number.isFinite(camHM)
  ) {
    return { kind: 'sky', distOverR: Number.POSITIVE_INFINITY, uOverHalfWidth: 0 };
  }
  const R = Math.max(finiteOr(ring.radiusM, 1000), 1000);
  const halfW = (Math.max(0, finiteOr(ring.widthM, 0)) * 0.5) / R;
  const uOverR = camUM / R;
  const wallH = Math.max(0, finiteOr(ring.rimWallHeightM, 0)) / R;
  const eps = clamp(camHM / R, 0, 0.99);
  const len = Math.max(Math.hypot(dir[0], dir[1], dir[2]), 1e-9);
  const dx = dir[0] / len;
  const dy = dir[1] / len;
  const dz = dir[2] / len;
  const a = dx * dx + dz * dz;
  if (a > 1e-12 && dz > 0.001) {
    const b = (1 - eps) * dz;
    const disc = Math.max(b * b + a * eps * (2 - eps), 0);
    const s = (b + Math.sqrt(disc)) / a;
    const uHit = uOverR + s * dy;
    if (s > 0.002 && Math.abs(uHit) <= halfW) {
      return { kind: 'arch', distOverR: s, uOverHalfWidth: uHit / Math.max(halfW, 1e-7) };
    }
    if (Math.abs(dy) > 1e-6 && wallH > 0) {
      const side = dy > 0 ? halfW : -halfW;
      const sw = (side - uOverR) / dy;
      if (sw > 0.0005 && sw < s) {
        const wx = sw * dx;
        const wz = sw * dz - (1 - eps);
        const altOverR = 1 - Math.hypot(wx, wz);
        if (altOverR >= 0 && altOverR <= wallH) {
          return { kind: 'wall', distOverR: sw, uOverHalfWidth: dy > 0 ? 1 : -1 };
        }
      }
    }
  }
  return { kind: 'sky', distOverR: Number.POSITIVE_INFINITY, uOverHalfWidth: 0 };
}

/** Packs float64-normalized `ProbeParams` (32 floats / 128 B) into `out` without allocating. */
export function buildProbeUniformData(
  light: ProbeLightState,
  camUM: number,
  camHM: number,
  out: Float32Array,
  mipIndex = 0,
  useHifiSkyView = false,
): void {
  const ring = light.ring;
  const R = Math.max(finiteOr(ring.radiusM, 1000), 1000);
  const safeCamUM = finiteOr(camUM, 0);
  const safeCamHM = finiteOr(camHM, 0);
  const safeMip = Number.isFinite(mipIndex)
    ? Math.max(0, Math.min(PROBE_MIPS - 1, Math.floor(mipIndex)))
    : 0;
  const ground = light.groundAlbedo ?? [0.18, 0.16, 0.12];
  const dstSize = Math.max(1, PROBE_SIZE >> safeMip);
  const srcSize = Math.max(1, PROBE_SIZE >> Math.max(0, safeMip - 1));
  const seedPhase = Number(ring.seed & 0xffffn) * 0.001;
  const sx = finiteOr(light.sunDir[0], 0);
  const sy = finiteOr(light.sunDir[1], 0);
  const sz = finiteOr(light.sunDir[2], 1);

  out[0] = (Math.max(0, finiteOr(ring.widthM, 0)) * 0.5) / R;
  out[1] = safeCamUM / R;
  out[2] = Math.max(0, finiteOr(ring.rimWallHeightM, 0)) / R;
  out[3] = clamp(safeCamHM / R, 0, 0.99);

  out[4] = Math.max(0, finiteOr(skyVerticalTau(ring), 0));
  out[5] = clamp(ring.oceanFraction, 0, 1);
  out[6] = Math.max(0, finiteOr(light.skyLight, 0));
  out[7] = clamp(light.warmth, 0, 1);

  out[8] = sx;
  out[9] = sy;
  out[10] = sz;
  out[11] = Math.cos(Math.max(finiteOr(ring.star.angularRadiusRad, 0.002), 0.002));

  out[12] = Math.max(0, finiteOr(light.sunColor[0], 1));
  out[13] = Math.max(0, finiteOr(light.sunColor[1], 1));
  out[14] = Math.max(0, finiteOr(light.sunColor[2], 1));
  out[15] = Math.max(0, finiteOr(light.archBrightness, DEFAULT_ARCH_BRIGHTNESS));

  out[16] = clamp(ring.atmosphere.tintRGB[0], 0, 1);
  out[17] = clamp(ring.atmosphere.tintRGB[1], 0, 1);
  out[18] = clamp(ring.atmosphere.tintRGB[2], 0, 1);
  out[19] = PROBE_SIZE;

  out[20] = clamp(ground[0], 0, 1, 0.18);
  out[21] = clamp(ground[1], 0, 1, 0.16);
  out[22] = clamp(ground[2], 0, 1, 0.12);
  out[23] = seedPhase;

  out[24] = dstSize;
  out[25] = srcSize;
  out[26] = 1.15 / srcSize;
  out[27] = safeMip;

  out[28] = useHifiSkyView ? 1 : 0;
  out[29] = clamp(light.sunVisible ?? 1, 0, 1, 1);
  out[30] = 0;
  out[31] = 0;
}

/** GPU sky-and-arch octahedral probe with pre-filtered roughness mip chain. */
export class ReflectionProbe {
  readonly format: HdrRgbStorageFormat;
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly sampler: GPUSampler;
  readonly #device: GPUDevice;
  readonly #bakePipeline: GPUComputePipeline;
  readonly #filterPipeline: GPUComputePipeline;
  readonly #sharedLayout: GPUBindGroupLayout;
  readonly #dummySkyTex: GPUTexture;
  readonly #dummySkyView: GPUTextureView;
  readonly #uniforms: GPUBuffer[] = [];
  #bakeBindGroup: GPUBindGroup | null = null;
  #boundSkyView: GPUTextureView | null;
  #boundSkySampler: GPUSampler | null;
  #lastUseSkyView = false;
  #lastSkyViewRevision = -1;
  readonly #filterBindGroups: GPUBindGroup[] = [];
  readonly #mipViews: GPUTextureView[] = [];
  #oddMips: GPUTexture | null = null;
  #copyPending = false;
  readonly #scratch = new Float32Array(PROBE_PARAMS_FLOATS);
  readonly #lastSunDir: [number, number, number] = [0, 0, 1];
  readonly #lastSunColor: [number, number, number] = [1, 1, 1];
  #lastLight: ProbeLightState | null = null;
  #dirty = true;
  #pendingDispatch = false;
  #rebuildCount = 0;
  #destroyed = false;

  constructor(device: GPUDevice) {
    this.#device = device;
    const computeVisibility = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 0x4;
    const uniformUsage =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        : 0x0040 | 0x0008;
    const compat = featureLevelOf(device) === 'compatibility';
    const probeTexUsage =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
        : 0x04 | 0x08;
    const dummySkyUsage =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        : 0x04 | 0x02;
    const probeFormat = selectHdrRgbStorageFormat(device);
    let activeFormat: HdrRgbStorageFormat = probeFormat;
    let texture: GPUTexture | null = null;
    let dummySkyTex: GPUTexture | null = null;
    try {
      const buildPipelinesForFormat = (fmt: HdrRgbStorageFormat) => {
        const filterLayout = device.createBindGroupLayout({
          label: 'reflections.probe.shared',
          entries: [
            { binding: 0, visibility: computeVisibility, buffer: { type: 'uniform' } },
            {
              binding: 1,
              visibility: computeVisibility,
              storageTexture: { access: 'write-only', format: fmt },
            },
            { binding: 2, visibility: computeVisibility, texture: { sampleType: 'float' } },
            { binding: 3, visibility: computeVisibility, sampler: { type: 'filtering' } },
          ],
        });
        const sharedPipelineLayout = device.createPipelineLayout({
          bindGroupLayouts: [filterLayout],
        });
        const module = device.createShaderModule({
          label: 'reflections.probe',
          code: buildProbeWgsl(fmt),
        });
        const bakePipeline = device.createComputePipeline({
          label: 'reflections.probe.bake',
          layout: sharedPipelineLayout,
          compute: { module, entryPoint: 'csBakeProbe' },
        });
        const filterPipeline = device.createComputePipeline({
          label: 'reflections.probe.filter',
          layout: sharedPipelineLayout,
          compute: { module, entryPoint: 'csPrefilterProbe' },
        });
        return { filterLayout, bakePipeline, filterPipeline };
      };

      const allocateProbeTexture = (fmt: HdrRgbStorageFormat) => {
        const tex = device.createTexture({
          label: 'reflections.probe',
          size: { width: PROBE_SIZE, height: PROBE_SIZE },
          mipLevelCount: PROBE_MIPS,
          format: fmt,
          usage: probeTexUsage | (compat ? GPUTextureUsage.COPY_DST : 0),
        });
        const allView = tex.createView({
          label: 'reflections.probe.all',
          baseMipLevel: 0,
          mipLevelCount: PROBE_MIPS,
        });
        const mipViews: GPUTextureView[] = [];
        for (let m = 0; m < PROBE_MIPS; m++) {
          mipViews.push(
            tex.createView({
              label: `reflections.probe.mip${m}`,
              baseMipLevel: m,
              mipLevelCount: 1,
            }),
          );
        }
        return { tex, allView, mipViews };
      };

      this.sampler = device.createSampler({
        label: 'reflections.probe.sampler',
        magFilter: 'linear',
        minFilter: 'linear',
        mipmapFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      for (let m = 0; m < PROBE_MIPS; m++) {
        this.#uniforms.push(
          device.createBuffer({
            label: `reflections.probe.u${m}`,
            size: PROBE_PARAMS_BYTES,
            usage: uniformUsage,
          }),
        );
      }

      dummySkyTex = device.createTexture({
        label: 'reflections.probe.dummySky',
        size: { width: 1, height: 1 },
        format: 'rgba8unorm',
        usage: dummySkyUsage,
      });
      this.#dummySkyTex = dummySkyTex;
      device.queue.writeTexture(
        { texture: dummySkyTex },
        new Uint8Array([0, 0, 0, 255]),
        { bytesPerRow: 4 },
        { width: 1, height: 1 },
      );
      this.#dummySkyView = dummySkyTex.createView();

      let builtPipes: ReturnType<typeof buildPipelinesForFormat>;
      let alloc: ReturnType<typeof allocateProbeTexture>;
      if (probeFormat !== PROBE_FALLBACK_FORMAT) {
        try {
          alloc = allocateProbeTexture(probeFormat);
          texture = alloc.tex;
          builtPipes = buildPipelinesForFormat(probeFormat);
        } catch {
          texture?.destroy();
          texture = null;
          activeFormat = PROBE_FALLBACK_FORMAT;
          alloc = allocateProbeTexture(PROBE_FALLBACK_FORMAT);
          texture = alloc.tex;
          builtPipes = buildPipelinesForFormat(PROBE_FALLBACK_FORMAT);
        }
      } else {
        alloc = allocateProbeTexture(PROBE_FALLBACK_FORMAT);
        texture = alloc.tex;
        builtPipes = buildPipelinesForFormat(PROBE_FALLBACK_FORMAT);
      }

      this.format = activeFormat;
      this.texture = alloc.tex;
      this.view = alloc.allView;
      // Compatibility dispatches cannot bind two different views of one texture.
      // Alternate textures so each filter still reads exactly the preceding level.
      if (compat) {
        this.#oddMips = device.createTexture({
          label: 'reflections.probe.odd',
          size: [PROBE_SIZE >> 1, PROBE_SIZE >> 1],
          mipLevelCount: PROBE_MIPS - 1,
          format: activeFormat,
          usage: probeTexUsage | GPUTextureUsage.COPY_SRC,
        });
      }
      for (let m = 0; m < alloc.mipViews.length; m++) {
        this.#mipViews.push(
          this.#oddMips && m % 2 === 1
            ? this.#oddMips.createView({ baseMipLevel: m - 1, mipLevelCount: 1 })
            : (alloc.mipViews[m] as GPUTextureView),
        );
      }
      const { filterLayout, bakePipeline, filterPipeline } = builtPipes;
      this.#sharedLayout = filterLayout;
      this.#bakePipeline = bakePipeline;
      this.#filterPipeline = filterPipeline;
      this.#boundSkyView = this.#dummySkyView;
      this.#boundSkySampler = this.sampler;
      this.#bakeBindGroup = this.#createBakeBindGroup(this.#dummySkyView, this.sampler);
      for (let m = 1; m < PROBE_MIPS; m++) {
        this.#filterBindGroups.push(
          device.createBindGroup({
            label: `reflections.probe.filter.bg${m}`,
            layout: filterLayout,
            entries: [
              { binding: 0, resource: { buffer: this.#uniforms[m] as GPUBuffer } },
              { binding: 1, resource: this.#mipViews[m] as GPUTextureView },
              { binding: 2, resource: this.#mipViews[m - 1] as GPUTextureView },
              { binding: 3, resource: this.sampler },
            ],
          }),
        );
      }
    } catch (err) {
      this.#oddMips?.destroy();
      dummySkyTex?.destroy();
      for (const u of this.#uniforms) u.destroy();
      this.#uniforms.length = 0;
      this.#filterBindGroups.length = 0;
      this.#mipViews.length = 0;
      texture?.destroy();
      throw err;
    }
  }

  get rebuildCount(): number {
    return this.#rebuildCount;
  }

  markDirty(): void {
    this.#dirty = true;
  }

  #createBakeBindGroup(skyView: GPUTextureView, skySampler: GPUSampler): GPUBindGroup {
    return this.#device.createBindGroup({
      label: 'reflections.probe.bake',
      layout: this.#sharedLayout,
      entries: [
        { binding: 0, resource: { buffer: this.#uniforms[0] as GPUBuffer } },
        { binding: 1, resource: this.#mipViews[0] as GPUTextureView },
        { binding: 2, resource: skyView },
        { binding: 3, resource: skySampler },
      ],
    });
  }

  /** Checks dirty state and uploads uniforms only when lighting, ring, or SkyViewLUT changed. Returns true if bake queued. */
  prepare(
    light: ProbeLightState,
    camUM: number,
    camHM: number,
    skyView: GPUTextureView | null = null,
    skySampler: GPUSampler | null = null,
    skyViewRevision = 0,
  ): boolean {
    if (this.#destroyed || !light?.ring || !light.sunDir || !light.sunColor) return false;
    const safeCamUM = finiteOr(camUM, 0);
    const safeCamHM = finiteOr(camHM, 0);
    const useSkyView =
      skyView !== null &&
      skySampler !== null &&
      skyVerticalTau(light.ring) > 0 &&
      safeCamHM < ringAirThicknessM(light.ring) &&
      Math.abs(safeCamUM) <= light.ring.widthM * 0.5;
    const targetView = useSkyView ? skyView : this.#dummySkyView;
    const targetSampler = useSkyView ? skySampler : this.sampler;
    const bindingChanged =
      targetView !== this.#boundSkyView || targetSampler !== this.#boundSkySampler;
    if (bindingChanged) {
      this.#boundSkyView = targetView;
      this.#boundSkySampler = targetSampler;
      this.#bakeBindGroup = this.#createBakeBindGroup(targetView, targetSampler);
    }
    const skyLutChanged =
      bindingChanged ||
      useSkyView !== this.#lastUseSkyView ||
      (useSkyView && skyViewRevision !== this.#lastSkyViewRevision);
    if (!this.#dirty && !skyLutChanged && !probeLightChanged(this.#lastLight, light)) {
      this.#pendingDispatch = false;
      return false;
    }
    this.#dirty = false;
    this.#lastUseSkyView = useSkyView;
    this.#lastSkyViewRevision = useSkyView ? skyViewRevision : -1;
    this.#pendingDispatch = true;
    this.#lastSunDir[0] = finiteOr(light.sunDir[0], 0);
    this.#lastSunDir[1] = finiteOr(light.sunDir[1], 0);
    this.#lastSunDir[2] = finiteOr(light.sunDir[2], 1);
    this.#lastSunColor[0] = Math.max(0, finiteOr(light.sunColor[0], 1));
    this.#lastSunColor[1] = Math.max(0, finiteOr(light.sunColor[1], 1));
    this.#lastSunColor[2] = Math.max(0, finiteOr(light.sunColor[2], 1));
    this.#lastLight = {
      ring: light.ring,
      sunDir: this.#lastSunDir,
      sunColor: this.#lastSunColor,
      skyLight: Math.max(0, finiteOr(light.skyLight, 0)),
      warmth: clamp(light.warmth, 0, 1),
      archBrightness: Math.max(0, finiteOr(light.archBrightness, DEFAULT_ARCH_BRIGHTNESS)),
      sunVisible: clamp(light.sunVisible ?? 1, 0, 1, 1),
    };
    for (let m = 0; m < PROBE_MIPS; m++) {
      buildProbeUniformData(light, safeCamUM, safeCamHM, this.#scratch, m, useSkyView);
      this.#device.queue.writeBuffer(
        this.#uniforms[m] as GPUBuffer,
        0,
        this.#scratch.buffer,
        this.#scratch.byteOffset,
        PROBE_PARAMS_BYTES,
      );
    }
    return true;
  }

  /** True when `prepare()` queued a probe bake/prefilter dispatch for the current frame. */
  get pendingDispatch(): boolean {
    return this.#pendingDispatch;
  }

  /** Dispatches mip-0 bake and mip 1..4 octahedral pre-filtering inside an open compute pass. */
  encodeIntoPass(pass: GPUComputePassEncoder): void {
    if (this.#destroyed || !this.#pendingDispatch || !this.#bakeBindGroup || !pass) return;
    this.#pendingDispatch = false;
    this.#rebuildCount++;
    this.#copyPending = this.#oddMips !== null;
    const wg0 = Math.ceil(PROBE_SIZE / PROBE_WG_SIZE);
    pass.setPipeline(this.#bakePipeline);
    pass.setBindGroup(0, this.#bakeBindGroup);
    pass.dispatchWorkgroups(wg0, wg0, 1);

    pass.setPipeline(this.#filterPipeline);
    for (let m = 1; m < PROBE_MIPS; m++) {
      const sz = Math.max(1, PROBE_SIZE >> m);
      const wg = Math.ceil(sz / PROBE_WG_SIZE);
      pass.setBindGroup(0, this.#filterBindGroups[m - 1] as GPUBindGroup);
      pass.dispatchWorkgroups(wg, wg, 1);
    }
  }

  /** Complete a compatibility bake after the compute pass ends, before SSR samples the chain. */
  finishBake(encoder: GPUCommandEncoder): void {
    if (!this.#copyPending || !this.#oddMips) return;
    for (let m = 1; m < PROBE_MIPS; m += 2) {
      const size = PROBE_SIZE >> m;
      encoder.copyTextureToTexture(
        { texture: this.#oddMips, mipLevel: m - 1 },
        { texture: this.texture, mipLevel: m },
        [size, size],
      );
    }
    this.#copyPending = false;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#oddMips?.destroy();
    this.#oddMips = null;
    this.#destroyed = true;
    this.#pendingDispatch = false;
    this.#lastLight = null;
    this.#boundSkyView = null;
    this.#boundSkySampler = null;
    this.#bakeBindGroup = null;
    this.#filterBindGroups.length = 0;
    this.#mipViews.length = 0;
    this.texture.destroy();
    this.#dummySkyTex.destroy();
    for (const u of this.#uniforms) u.destroy();
    this.#uniforms.length = 0;
  }
}
