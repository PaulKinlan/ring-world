// Which passes run while the player is outside the ring (#4953). Out there there is no air and
// no ground under the eye: the atmosphere, sky, cloud, water and ground passes have nothing to
// draw, and their temporal history from inside would bleed into the first frames outside (and
// the other way on the way back in). `HullFrameGate` is the one place that decides this.
import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { HULL_PASS_ORDER } from './types.ts';

/**
 * Passes that keep running outside, by name: the hull pass itself, the resolve and post chain
 * that turn its picture into pixels, and the debug overlay.
 */
export const HULL_OUTSIDE_KEEP_PASSES: ReadonlySet<string> = new Set(['hull', 'debug']);

/**
 * Atmosphere passes that live outside the `[sky, resolve)` band (look-up-table compute at
 * `prepare`, the hi-fi apply step) and must also stop outside.
 */
export const HULL_OUTSIDE_ATMOSPHERE_PASSES: ReadonlySet<string> = new Set([
  'atmosphere',
  'atmosphere-hifi',
  'atmo-hifi-apply',
  'airglow-limb',
  'clouds',
  'sky',
]);

/**
 * True when `pass` must not encode while the player is outside the ring: every pass ordered from
 * the shadow maps up to the resolve (sky, prepass, ground, water, atmosphere and every overlay
 * drawn into the inside scene), plus named atmosphere work elsewhere. The hull pass, the resolve
 * (800), post (850) and debug (900) keep running.
 */
export function isPassSuppressedOutside(pass: Pick<RenderPass, 'name' | 'order'>): boolean {
  if (HULL_OUTSIDE_KEEP_PASSES.has(pass.name)) return false;
  if (HULL_OUTSIDE_ATMOSPHERE_PASSES.has(pass.name)) return true;
  const order = pass.order;
  if (order === HULL_PASS_ORDER) return false;
  return order >= PASS_ORDER.shadows && order < PASS_ORDER.resolve;
}

interface ResettablePass extends RenderPass {
  resetHistory?(): void;
}

/**
 * Per-frame gate for the renderer's ordered pass list. `setOutside(true)` switches the frame to
 * the outside set; every change of side resets temporal history on every pass that keeps any
 * (so no target written on one side is read on the other). `filterInto` writes the passes to
 * encode this frame into a reused array: no allocation per frame.
 */
export class HullFrameGate {
  #outside = false;
  #transitions = 0;

  /** True while the outside set is in force. */
  get outside(): boolean {
    return this.#outside;
  }

  /** Number of times the gate has changed side. */
  get transitions(): number {
    return this.#transitions;
  }

  /**
   * Sets the side. On a change, calls `resetHistory()` on every pass in `passes` that has one,
   * and returns true.
   */
  setOutside(outside: boolean, passes: readonly RenderPass[]): boolean {
    const next = Boolean(outside);
    if (next === this.#outside) return false;
    this.#outside = next;
    this.#transitions++;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i] as ResettablePass | undefined;
      if (!p || typeof p.resetHistory !== 'function') continue;
      try {
        p.resetHistory();
      } catch {
        // A pass that cannot reset is still gated; it must not break the frame.
      }
    }
    return true;
  }

  /** True when `pass` should encode this frame. */
  shouldEncode(pass: Pick<RenderPass, 'name' | 'order'>): boolean {
    return !this.#outside || !isPassSuppressedOutside(pass);
  }

  /** Writes the passes that should encode this frame into `out` (cleared first) and returns it. */
  filterInto<T extends Pick<RenderPass, 'name' | 'order'>>(passes: readonly T[], out: T[]): T[] {
    out.length = 0;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i] as T;
      if (this.shouldEncode(p)) out.push(p);
    }
    return out;
  }
}
