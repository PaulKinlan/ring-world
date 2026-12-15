import { absS, type FrameContext, type RenderPass, type RingSpec } from '@arcward/core';
import { createLightSample, frameLightAtInto } from '@arcward/light';
import { isMeadowButterfliesPosInOneillWindow } from '../meadow-butterflies/placement.ts';
import { MANAGED_MICRO_ECOLOGY_IDS as ids } from './pass-filter.ts';

export { ids as MANAGED_MICRO_ECOLOGY_IDS };
export type LifeDensityMode = 'minimal' | 'serene' | 'rich';
export const DEFAULT_LIFE_DENSITY_MODE = 'serene';
export interface MicroEcologyPassControl {
  setSerenityGain?(gain: number, densityScale: number): void;
  setFireflySuppressed?(suppressed: boolean): void;
}
interface Vista {
  agl: number;
  ground: number;
  relief: number;
  cover: number;
  sunDirZ: number;
  duskResponse: 'sharp' | 'gradual' | 'erratic';
  window: boolean;
  airless: boolean;
  wrecked: boolean;
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const BARREN = new Set([
  'glacial-icecap-v1',
  'volcanic-caldera-v1',
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
]);
const SILENT = 0.005;
const ENTER = 0.15;
const MARGIN = 0.08;
const MEADOW_FIREFLIES_INDEX = ids.indexOf('meadow-fireflies');
const MICRO_LIFE_INDEX = ids.indexOf('micro-life');

export class MicroEcologySerenityDirector {
  readonly gains = new Float64Array(ids.length);
  readonly #scores = new Float64Array(ids.length);
  readonly #age = new Float64Array(ids.length);
  readonly #override = new Int8Array(ids.length);
  #selected = 0;
  #requested = 0;
  mode: LifeDensityMode;

  constructor(mode: LifeDensityMode = DEFAULT_LIFE_DENSITY_MODE, flags?: ReadonlySet<string>) {
    this.mode = mode;
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (!id) continue;
      const muted =
        flags?.has(`no-${id}`) ||
        flags?.has(`-${id}`) ||
        (id === 'micro-life' && flags?.has('no-render-hifi') && !flags.has(id));
      // `micro-life` ships in `m15-hifi` defaults, so its presence in `flags` does not pin it to 1.0.
      this.#override[i] = muted ? -1 : id !== 'micro-life' && flags?.has(id) ? 1 : 0;
    }
  }

  reset(): void {
    this.#selected = 0;
    this.gains.fill(0);
    this.#age.fill(0);
  }

  #score(v: Vista): void {
    const day = clamp(
      0.5 + v.sunDirZ * (v.duskResponse === 'sharp' ? 12 : v.duskResponse === 'erratic' ? 3 : 5),
    );
    const below = Math.max(0, -v.ground);
    const water = clamp(1 - Math.abs(v.ground) / 46);
    const near = clamp(1 - Math.max(0, v.agl) / 160);
    const meadow = v.ground >= 0 ? v.cover * (1 - v.relief) * near : 0;
    const sky = clamp(1 - Math.abs(v.agl - 240) / 1100);
    const s = this.#scores;
    s[0] = below > 0 ? near * clamp(1 - below / 70) : 0;
    s[1] = below > 0 ? near * clamp(1 - below / 110) * (0.65 + 0.35 * day) : 0;
    s[2] = meadow * (1 - day);
    s[3] = meadow * day;
    s[4] = below === 0 ? water * near * day * v.cover : 0;
    s[5] = v.relief * sky * day;
    s[6] = sky * (0.3 + 0.35 * day);
    s[7] = below === 0 ? sky * day * (0.32 + 0.55 * v.relief) : 0;
    s[MICRO_LIFE_INDEX] = below === 0 ? near * (0.28 + 0.14 * day * v.cover) : 0;
  }

  /** Returns a bitset of first-time chunk requests. No sorting, temporary
   * arrays, closures or iterators on the frame path. */
  evaluate(v: Vista, dtS: number): number {
    if (this.mode === 'minimal' || v.window || v.airless || v.wrecked) {
      this.reset();
      return 0;
    }
    const cap = this.mode === 'rich' ? 3 : 2;
    const dt = Number.isFinite(dtS) ? Math.max(0, dtS) : 0;
    this.#score(v);
    // Give incumbents a margin (including over the entry threshold), and
    // reserve their position outright during the four-second dwell.
    for (let i = 0; i < ids.length; i++) {
      const held = this.#selected & (1 << i);
      const age = held ? (this.#age[i] ?? 0) + dt : 0;
      this.#age[i] = age;
      const score = this.#override[i] || this.#scores[i] || 0;
      this.#scores[i] = held && age < 4 ? 3 : score + (held ? MARGIN : 0);
    }
    let winners = 0;
    for (let k = 0; k < cap; k++) {
      let best = ENTER;
      let bit = 0;
      for (let i = 0; i < ids.length; i++) {
        const rank = this.#scores[i] ?? 0;
        if (!(winners & (1 << i)) && rank > best) {
          best = rank;
          bit = 1 << i;
        }
      }
      winners |= bit;
    }
    const alpha = 1 - Math.exp(-dt / 0.6);
    let room = cap;
    // A departing slot owns its seat until silent. On an explicit downshift
    // discard surplus tails immediately rather than breaching the new cap.
    for (let i = 0; i < ids.length; i++) {
      if (winners & (1 << i) && this.#selected & (1 << i)) room--;
    }
    for (let i = 0; i < ids.length; i++) {
      const bit = 1 << i;
      if (winners & bit && this.#selected & bit) continue;
      const tail = (this.gains[i] ?? 0) * (1 - alpha);
      this.gains[i] = room > 0 && tail > SILENT ? tail : 0;
      if (this.gains[i]) room--;
    }
    let next = 0;
    for (let i = 0; i < ids.length; i++) {
      const bit = 1 << i;
      if (!(winners & bit)) continue;
      if (!(this.#selected & bit)) {
        if (!this.gains[i] && room === 0) continue;
        if (!this.gains[i]) room--;
        this.#age[i] = dt;
      }
      next |= bit;
      const gain = this.gains[i] ?? 0;
      this.gains[i] = gain + (1 - gain) * alpha;
    }
    this.#selected = next;
    const requests = next & ~this.#requested;
    this.#requested |= next;
    return requests;
  }
}

interface Terrain extends RenderPass {
  sampleResidentHeight?(ts0: number, s: number, u: number): number | null;
}

/** Render adapter. Use resident terrain, never generate or fetch a tile to
 * determine habitat. The shared light sampler includes orbital night/eclipses. */
export class VistaEcology extends MicroEcologySerenityDirector {
  readonly #light = createLightSample();
  readonly #vista: Vista = {
    agl: 0,
    ground: 0,
    relief: 0,
    cover: 0,
    sunDirZ: 0,
    duskResponse: 'gradual',
    window: false,
    airless: false,
    wrecked: false,
  };
  #ring: RingSpec | null = null;
  readonly #cylinder: boolean;
  constructor(mode: LifeDensityMode, flags: ReadonlySet<string>) {
    super(mode, flags);
    this.#cylinder = flags.has('cylinder-light-sources');
  }

  frame(ctx: FrameContext & { dtS?: number }, passes: readonly RenderPass[]): number {
    const { ring, view } = ctx;
    const v = this.#vista;
    if (ring !== this.#ring) {
      this.reset();
      this.#ring = ring;
      v.airless = !(ring.atmosphere.density > 0);
      v.wrecked = ring.condition === 'wrecked';
      // Match the worldgen biosphere light profile without importing worldgen.
      const l = ring.light;
      v.duskResponse =
        l.kind === 'squares'
          ? 'sharp'
          : l.kind === 'artificial' && l.artificial.condition < 0.7
            ? 'erratic'
            : 'gradual';
      v.cover = BARREN.has(ring.generator ?? '') ? 0 : 1;
    }
    v.window = isMeadowButterfliesPosInOneillWindow(ring, view);
    if (this.mode !== 'minimal' && !v.window && !v.airless && !v.wrecked) {
      frameLightAtInto(ring, absS(view), view.u, ctx.timeS, this.#light, this.#cylinder);
      v.sunDirZ = Math.min(this.#light.sunDirLocal[2], this.#light.sunVisible - 0.5);
      let terrain: Terrain | undefined;
      for (let i = 0; i < passes.length; i++)
        if (passes[i]?.name === 'terrain') {
          terrain = passes[i];
          break;
        }
      const { ts0, s, u, h } = view;
      const floor = terrain?.sampleResidentHeight?.(ts0, s, u);
      v.ground = floor ?? 0;
      v.agl = h - v.ground;
      v.relief =
        floor == null
          ? 0
          : clamp(
              Math.max(
                Math.abs((terrain?.sampleResidentHeight?.(ts0, s + 48, u) ?? floor) - floor),
                Math.abs((terrain?.sampleResidentHeight?.(ts0, s, u + 48) ?? floor) - floor),
              ) / 24,
            );
    }
    return this.evaluate(v, ctx.dtS ?? 0);
  }

  allow(pass: RenderPass & MicroEcologyPassControl): boolean {
    const index = ids.indexOf(pass.name as (typeof ids)[number]);
    if (index < 0) return true;
    const gain = this.gains[index] ?? 0;
    pass.setSerenityGain?.(gain, this.mode === 'minimal' ? 0 : this.mode === 'rich' ? 1 : 0.75);
    if (index === MICRO_LIFE_INDEX) {
      pass.setFireflySuppressed?.((this.gains[MEADOW_FIREFLIES_INDEX] ?? 0) > SILENT);
    }
    return gain > SILENT;
  }
}
