// render-compat-audit (#4919, idea W10, design 50): runs the renderer on a WebGPU
// compatibility-mode device and collects the validation errors pass by pass. It fixes
// nothing and nothing in the game imports it: the report it feeds is
// docs/perf/2026-12-compat-audit.md.
//
// Compatibility mode is a slightly restricted WebGPU for older graphics APIs (OpenGL ES
// 3.1, Direct3D 11). A page asks for it with `requestAdapter({ featureLevel:
// 'compatibility' })`; the device then enforces the restrictions unless the feature
// `core-features-and-limits` is requested, and `createGpu` never requests it. So a machine
// with full WebGPU can run this audit: the adapter may be a full one, the device is not.
//
// How errors are attributed: each pass gets a renderer of its own with that pass alone, so
// every validation error of the run belongs to that pass or to the frame the renderer
// builds around it. A run with no passes gives the frame's own errors, which are taken out
// of each pass's list. Running the same passes in `core` mode gives the errors that are
// not about compatibility at all.
import type { Quality, QualityPreset, RenderPass, RingSpec } from '@arcward/core';
import type { LazyPassEntry, PassModule } from '../frame/pass-filter.ts';
import { discoverLazyPasses, enabledLazyPasses } from '../frame/passes-lazy.ts';
import { Renderer } from '../frame/renderer.ts';
import { FakeView } from '../frame/testing.ts';

/** A device that has this feature is a full WebGPU device: the audit would prove nothing. */
export const CORE_FEATURE = 'core-features-and-limits';

export type CompatAuditMode = 'compatibility' | 'core';

/** The limits compatibility mode lowers by default, and the ones the renderer leans on. */
export const AUDIT_LIMITS = [
  'maxTextureDimension2D',
  'maxTextureArrayLayers',
  'maxColorAttachments',
  'maxBindGroups',
  'maxSampledTexturesPerShaderStage',
  'maxStorageBuffersPerShaderStage',
  'maxStorageBuffersInVertexStage',
  'maxStorageBuffersInFragmentStage',
  'maxStorageTexturesPerShaderStage',
  'maxStorageTexturesInVertexStage',
  'maxStorageTexturesInFragmentStage',
  'maxUniformBufferBindingSize',
  'maxStorageBufferBindingSize',
  'maxInterStageShaderVariables',
  'maxVertexAttributes',
  'maxComputeWorkgroupStorageSize',
  'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX',
] as const;

export interface CompatAuditOptions {
  /** The render flags to audit under: the page's default-on set for the report. */
  readonly flags: ReadonlySet<string>;
  readonly ring: RingSpec;
  /** Default `compatibility`. `core` is the control run. */
  readonly mode?: CompatAuditMode;
  /**
   * `default` (the default): the device gets compatibility mode's default limits, as the
   * game would today. `adapter`: every limit in `AUDIT_LIMITS` is raised to what the
   * adapter offers, which shows the restrictions that a too-low limit hides (a bind group
   * layout that fails on a limit never gets as far as its pipeline).
   */
  readonly limits?: 'default' | 'adapter';
  /**
   * What-if: rewrite `@interpolate(flat)` to `@interpolate(flat, either)` in every shader
   * before it is compiled, as the fix for that restriction would, to see what a pass hits
   * next. Default false.
   */
  readonly assumeFlatFixed?: boolean;
  /** Default `high`: the hero settings switch the most code on. */
  readonly quality?: Quality;
  readonly preset?: QualityPreset;
  /** Default 256 x 144. */
  readonly size?: { readonly width: number; readonly height: number };
  /** Frames drawn per run after the pass is up. Default 3. */
  readonly frames?: number;
  /** Default: every pass in the package, filtered by `flags` and `ring`. */
  readonly entries?: readonly LazyPassEntry[];
  /** Only these pass folders (after the flag filter). */
  readonly only?: readonly string[];
  /** How long one pass may take to come up. Default 30 s. */
  readonly initTimeoutMs?: number;
  /** Default `navigator.gpu`. */
  readonly gpu?: GPU;
  /** Called after each run, for progress output. */
  readonly onRun?: (run: CompatAuditRun, done: number, total: number) => void;
}

export interface CompatAuditRun {
  /** The pass folder, `src/<id>/pass.ts`. `(frame)` for the run with no passes. */
  readonly id: string;
  /** The pass's own name, when it got as far as being created. */
  readonly name: string;
  /** `ok`: created and drawn. `init-failed`: `init` threw. `timeout`: never came up. */
  readonly status: 'ok' | 'init-failed' | 'timeout' | 'load-failed';
  /** What `init`, `encode` or `prepass` threw, if anything. */
  readonly thrown: readonly string[];
  /** Validation (and out-of-memory) errors of this run, first seen first, without the frame's own. */
  readonly errors: readonly string[];
  readonly ms: number;
}

export interface CompatAuditResult {
  readonly mode: CompatAuditMode;
  /** False when the device turned out to be a full WebGPU device: the audit is void. */
  readonly enforced: boolean;
  readonly adapter: Readonly<Record<string, string>>;
  /** True when the adapter itself could do full WebGPU (the restrictions are still enforced). */
  readonly adapterCore: boolean;
  readonly adapterFeatures: readonly string[];
  readonly deviceFeatures: readonly string[];
  /** `[device, adapter]` for each of `AUDIT_LIMITS`. */
  readonly limits: Readonly<Record<string, readonly [number, number]>>;
  /** Errors of the renderer's own frame, with no passes. */
  readonly frame: CompatAuditRun;
  readonly passes: readonly CompatAuditRun[];
}

const MAX_MESSAGE = 900;

function messageOf(e: unknown): string {
  const raw =
    e instanceof Error
      ? e.message
      : typeof (e as { message?: unknown })?.message === 'string'
        ? (e as { message: string }).message
        : String(e);
  return raw.length > MAX_MESSAGE ? `${raw.slice(0, MAX_MESSAGE)}...` : raw;
}

interface Capture {
  errors: string[];
  adapter: GPUAdapter | null;
  device: GPUDevice | null;
}

/**
 * A `GPU` that hands out adapters of the given feature level and records every error of
 * the devices made from them: uncaptured ones, and those popped from an error scope (the
 * renderer wraps pass set-up in scopes, which would otherwise swallow them into obs).
 */
export function auditGpu(
  real: GPU,
  mode: CompatAuditMode,
  capture: Capture,
  limits: 'default' | 'adapter' = 'default',
  assumeFlatFixed = false,
): GPU {
  const record = (e: unknown) => {
    if (e) capture.errors.push(messageOf(e));
  };
  const hookDevice = (device: GPUDevice) => {
    capture.device = device;
    device.addEventListener('uncapturederror', (ev) => {
      record((ev as GPUUncapturedErrorEvent).error);
    });
    if (assumeFlatFixed) {
      const create = device.createShaderModule.bind(device);
      device.createShaderModule = (d: GPUShaderModuleDescriptor) =>
        create({
          ...d,
          code: d.code.replace(/@interpolate\(\s*flat\s*\)/g, '@interpolate(flat, either)'),
        });
    }
    const pop = device.popErrorScope.bind(device);
    device.popErrorScope = () =>
      pop().then((e) => {
        record(e);
        return e;
      });
  };
  const shim = {
    requestAdapter: async (options?: GPURequestAdapterOptions) => {
      const adapter = await real.requestAdapter({
        ...options,
        featureLevel: mode,
      } as GPURequestAdapterOptions);
      if (!adapter) return null;
      capture.adapter = adapter;
      const requestDevice = adapter.requestDevice.bind(adapter);
      adapter.requestDevice = async (descriptor?: GPUDeviceDescriptor) => {
        let wanted = descriptor;
        if (limits === 'adapter') {
          const requiredLimits: Record<string, number | undefined> = {
            ...descriptor?.requiredLimits,
          };
          for (const k of AUDIT_LIMITS) {
            const v = (adapter.limits as unknown as Record<string, unknown>)[k];
            if (typeof v === 'number') requiredLimits[k] = v;
          }
          wanted = { ...descriptor, requiredLimits };
        }
        const device = await requestDevice(wanted);
        hookDevice(device);
        return device;
      };
      return adapter;
    },
    getPreferredCanvasFormat: () => real.getPreferredCanvasFormat(),
    get wgslLanguageFeatures() {
      return real.wgslLanguageFeatures;
    },
  };
  return shim as unknown as GPU;
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

function unique(list: readonly string[], without: ReadonlySet<string> = new Set()): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of list) {
    if (seen.has(m) || without.has(m)) continue;
    seen.add(m);
    out.push(m);
  }
  return out;
}

interface RunFacts {
  adapter: GPUAdapter | null;
  device: { features: string[]; limits: Record<string, number> } | null;
}

/** One renderer with `entry` alone (or no passes), a few frames, then torn down. */
async function runOne(
  opts: CompatAuditOptions,
  entry: LazyPassEntry | null,
  facts: RunFacts,
): Promise<CompatAuditRun & { raw: string[] }> {
  const t0 = performance.now();
  const mode = opts.mode ?? 'compatibility';
  const capture: Capture = { errors: [], adapter: null, device: null };
  const thrown: string[] = [];
  let name = '';
  let status: CompatAuditRun['status'] = entry ? 'timeout' : 'ok';
  let settled: () => void = () => {};
  const initSettled = new Promise<void>((res) => {
    settled = res;
  });

  // Wrap the pass so its own name, the outcome of `init` and anything it throws are seen
  // here: the renderer reports those to obs and carries on.
  const wrapped: LazyPassEntry[] = entry
    ? [
        {
          id: entry.id,
          ...(entry.meta ? { meta: entry.meta } : {}),
          load: async (): Promise<PassModule> => {
            let mod: PassModule;
            try {
              mod = await entry.load();
            } catch (e) {
              status = 'load-failed';
              thrown.push(`load: ${messageOf(e)}`);
              settled();
              throw e;
            }
            const factory = mod.default;
            return {
              ...mod,
              default: () => {
                const pass = factory();
                name = pass.name;
                const guard = <K extends 'encode' | 'prepass'>(key: K) => {
                  const fn = pass[key] as ((...a: unknown[]) => void) | undefined;
                  if (typeof fn !== 'function') return;
                  (pass as unknown as Record<string, unknown>)[key] = (...a: unknown[]) => {
                    try {
                      fn.apply(pass, a);
                    } catch (e) {
                      thrown.push(`${key}: ${messageOf(e)}`);
                      throw e;
                    }
                  };
                };
                const init = pass.init.bind(pass);
                (pass as { init: RenderPass['init'] }).init = async (device, ring) => {
                  try {
                    await init(device, ring);
                    status = 'ok';
                  } catch (e) {
                    status = 'init-failed';
                    thrown.push(`init: ${messageOf(e)}`);
                    throw e;
                  } finally {
                    settled();
                  }
                };
                guard('encode');
                guard('prepass');
                return pass;
              },
            };
          },
        },
      ]
    : [];

  const view = new FakeView();
  // 10 m above the datum, looking along +s and a little down, as the render tests do.
  view.set({ ts0: 0, s: 3, u: 2, h: 10, yaw: 0.3, pitch: -0.35, fovRad: 1.2 }, true);
  const renderer = new Renderer({
    size: opts.size ?? { width: 256, height: 144 },
    flags: opts.flags,
    quality: opts.quality ?? 'high',
    ...(opts.preset ? { preset: opts.preset } : {}),
    lazyPasses: wrapped,
    view,
    input: null,
    gpu: auditGpu(
      opts.gpu ?? navigator.gpu,
      mode,
      capture,
      opts.limits ?? 'default',
      opts.assumeFlatFixed ?? false,
    ),
    onFatal: (reason) => thrown.push(`fatal: ${reason}`),
  });
  try {
    await renderer.start();
    const device = capture.device;
    if (device && !facts.device) {
      const limits: Record<string, number> = {};
      for (const k of AUDIT_LIMITS) {
        const v = (device.limits as unknown as Record<string, unknown>)[k];
        if (typeof v === 'number') limits[k] = v;
      }
      facts.device = { features: [...device.features].map(String).sort(), limits };
      facts.adapter = capture.adapter;
    }
    renderer.setRing(opts.ring);
    if (entry) {
      await Promise.race([initSettled, sleep(opts.initTimeoutMs ?? 30_000)]);
      // The renderer installs the pass a microtask or two after `init` resolves.
      await sleep(0);
    }
    const frames = opts.frames ?? 3;
    for (let i = 0; i < frames; i++) {
      view.set({ s: 3 + i * 0.5 });
      renderer.frame(performance.now() + i * 16.7);
      await sleep(0);
    }
    // Validation runs in the GPU process: wait for the queue, then for the error events.
    await device?.queue.onSubmittedWorkDone().catch(() => {});
    await sleep(20);
  } catch (e) {
    thrown.push(`renderer: ${messageOf(e)}`);
  } finally {
    renderer.destroy();
  }
  const raw = capture.errors.slice();
  return {
    id: entry?.id ?? '(frame)',
    name,
    status,
    thrown: unique(thrown),
    errors: unique(raw),
    raw,
    ms: Math.round(performance.now() - t0),
  };
}

/**
 * Runs the audit: the frame alone, then each enabled pass alone. Slow (one device per
 * pass): for the report and for a small test, not for every `pnpm check`.
 */
export async function auditCompatibility(opts: CompatAuditOptions): Promise<CompatAuditResult> {
  const mode = opts.mode ?? 'compatibility';
  const all = enabledLazyPasses(opts.entries ?? discoverLazyPasses(), opts.flags, opts.ring);
  const only = opts.only ? new Set(opts.only) : null;
  const entries = only ? all.filter((e) => only.has(e.id)) : all;
  const facts: RunFacts = { adapter: null, device: null };

  const frame = await runOne(opts, null, facts);
  const frameErrors = new Set(frame.errors);
  const passes: CompatAuditRun[] = [];
  for (const entry of entries) {
    const run = await runOne(opts, entry, facts);
    const { raw: _raw, ...rest } = run;
    const cleaned: CompatAuditRun = { ...rest, errors: unique(run.errors, frameErrors) };
    passes.push(cleaned);
    opts.onRun?.(cleaned, passes.length, entries.length);
  }

  const info = facts.adapter?.info as unknown as Record<string, unknown> | undefined;
  const adapter: Record<string, string> = {};
  for (const k of ['vendor', 'architecture', 'device', 'description']) {
    const v = info?.[k];
    adapter[k] = typeof v === 'string' ? v : '';
  }
  const limits: Record<string, readonly [number, number]> = {};
  for (const k of AUDIT_LIMITS) {
    const d = facts.device?.limits[k];
    const a = (facts.adapter?.limits as unknown as Record<string, unknown> | undefined)?.[k];
    if (typeof d === 'number') limits[k] = [d, typeof a === 'number' ? a : Number.NaN];
  }
  const deviceFeatures = facts.device?.features ?? [];
  const { raw: _frameRaw, ...frameRun } = frame;
  return {
    mode,
    enforced: mode === 'compatibility' && !deviceFeatures.includes(CORE_FEATURE),
    adapter,
    adapterCore: facts.adapter?.features.has(CORE_FEATURE) ?? false,
    adapterFeatures: facts.adapter ? [...facts.adapter.features].map(String).sort() : [],
    deviceFeatures,
    limits,
    frame: frameRun,
    passes,
  };
}
