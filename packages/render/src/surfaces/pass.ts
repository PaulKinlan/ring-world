// Opt-in activator pass enabling `TerrainPass`'s live `@group(3)` hybrid surface material library
// (`terrain-material.wgsl`, #161) whenever `?flags=surfaces` is present, without widening
// `@arcward/core`'s `FrameContext` or touching `Renderer`.
import {
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SURFACES_FLAG } from '../terrain/materials/index.ts';

interface TerrainSurfaceTarget extends RenderPass {
  setSurfacesEnabled(enabled: boolean): void;
}

function findTerrainSurfaceTarget(
  passes: readonly RenderPass[] | undefined,
): TerrainSurfaceTarget | null {
  if (!Array.isArray(passes)) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as Partial<TerrainSurfaceTarget> | undefined;
    if (p && typeof p.setSurfacesEnabled === 'function') {
      return p as TerrainSurfaceTarget;
    }
  }
  return null;
}

/** Feature flag gating hybrid terrain surface materials (`?flags=surfaces`). */
export const flag = SURFACES_FLAG;

/** Runs at `PASS_ORDER.prepare` (20) so both terrain prepass (150) and lit pass (200) see the toggle. */
export class TerrainSurfacesPass implements RenderPass {
  readonly name = 'surfaces';
  readonly order = PASS_ORDER.prepare;

  #bound: TerrainSurfaceTarget | null = null;
  #destroyed = false;

  async init(_device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.#destroyed = false;
  }

  setRing(_ring: RingSpec): void {}

  encode(ctx: FrameContext): void {
    if (this.#destroyed || !ctx) return;
    const target = findTerrainSurfaceTarget((ctx as HifiFrameContext).passes);
    if (target === this.#bound) return;
    const prev = this.#bound;
    this.#bound = null;
    if (prev) {
      try {
        prev.setSurfacesEnabled(false);
      } catch {
        // Ignore teardown errors from a superseded terrain pass.
      }
    }
    if (target) {
      try {
        target.setSurfacesEnabled(true);
        this.#bound = target;
      } catch {
        // Ignore faulty target toggle hooks so encode() never aborts the frame.
      }
    }
  }

  destroy(): void {
    this.#destroyed = true;
    const prev = this.#bound;
    this.#bound = null;
    if (prev) {
      try {
        prev.setSurfacesEnabled(false);
      } catch {
        // Ignore teardown errors during pass destruction.
      }
    }
  }
}

export function createTerrainSurfacesPass(): TerrainSurfacesPass {
  return new TerrainSurfacesPass();
}

const factory: RenderPassFactory = createTerrainSurfacesPass;
export default factory;
