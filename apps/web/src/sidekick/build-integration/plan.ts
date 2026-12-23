import { buildCapabilities, validateArgs } from '@arcward/capabilities';
import type { Blueprint, BuildJob, BuildStep, ResolvedSidekickRef, RingSpec } from '@arcward/core';
import { heightAt, ringContext } from '@arcward/worldgen';
import type { SidekickBrain } from '../brain/types.ts';
import type { mountSidekickCost } from '../cost/index.ts';
import { BUILDING_PART_KINDS, runLayoutScript } from '../sandbox/index.ts';
import { validateBuildStep } from '../stream/index.ts';

type Meter = ReturnType<typeof mountSidekickCost>;

/** Freeze tools from the owner's wish, before reading the scene. */
export function permitted(command: string) {
  const tools = new Set<string>();
  if (/\b(modify|change|rotate|swap|remove|taller|shorter|wider|fix|refine)\b/i.test(command))
    tools.add('build.modify');
  if (/\bsave\b/i.test(command)) tools.add('build.save');
  if (!tools.size || /\b(build|place|create|construct)\b/i.test(command)) {
    tools.add('build.place_blueprint');
    tools.add('build.layout_script');
  }
  return tools;
}

export function validator(
  tools: ReadonlySet<string>,
  refs: readonly ResolvedSidekickRef[],
  local: boolean,
) {
  return (raw: unknown) => {
    const result = validateBuildStep(raw);
    if (!result.ok) return result;
    const { step } = result;
    const tool = step.kind === 'place' ? 'build.place_blueprint' : `build.${step.kind}`;
    if (
      !tools.has(tool) ||
      (step.kind === 'modify' && !refs.some((r) => r.ref === '@selected' && r.selected)) ||
      ('at' in step &&
        step.at !== '@player' &&
        !(step.at === '@target' && refs.some((r) => r.ref === '@target'))) ||
      (step.kind === 'place' &&
        (step.blueprint.tags !== undefined || (local && step.blueprint.parts.length > 40)))
    )
      return { ok: false as const, reason: 'Outside this wish' };
    return result;
  };
}

export async function* localPlan(
  brain: SidekickBrain,
  job: BuildJob,
  card: string,
  tools: ReadonlySet<string>,
  signal: AbortSignal,
) {
  // A small, offline example also works on browsers without the Prompt API.
  if (/^(?:build |make |place )?(?:a )?(?:lookout )?tower[.!]?$/i.test(job.request)) {
    const blueprint: Blueprint = { v: 1, footprintM: [4, 4], parts: [] };
    for (let h = 0; h < 8; h++)
      for (let s = 0; s < 2; s++)
        for (let u = 0; u < 2; u++) {
          blueprint.parts.push({
            s,
            u,
            h,
            rot: 0,
            kind:
              h === 7
                ? 'roof-slate'
                : h === 6
                  ? 'window-wall'
                  : h === 0 && !s && !u
                    ? 'door-frame'
                    : 'stone-wall',
          });
        }
    yield `${JSON.stringify({ kind: 'place', at: '@target', blueprint })}\n`;
    return;
  }
  const capabilities = buildCapabilities({ sidekick: true, 'sidekick-build': true }).filter(
    (c) => tools.has(c.name) && c.name !== 'build.layout_script',
  );
  const { ownerId, sidekick, taskId: commandId } = job;
  const calls = await brain.plan(
    { kind: 'command', ownerId, sidekick, commandId, text: job.request },
    card,
    { ownerId, sidekick, capabilities, contextPack: capabilities.map((c) => c.name), validateArgs },
    null,
    { signal },
  );
  for (const c of calls) {
    if (c.ownerId !== ownerId || c.commandId !== commandId || !tools.has(c.tool)) continue;
    const kind =
      c.tool === 'build.place_blueprint' ? 'place' : c.tool === 'build.modify' ? 'modify' : 'save';
    yield `${JSON.stringify({ ...c.args, kind })}\n`;
  }
}

export async function* hostedPlan(
  meter: Meter,
  job: BuildJob,
  card: string,
  signal: AbortSignal,
  views?: readonly ArrayBuffer[],
) {
  const { ownerId, sidekick, taskId, request: command } = job;
  const captures = views?.map((buffer) => {
    const bytes = new Uint8Array(buffer);
    let data = '';
    for (let i = 0; i < bytes.length; i += 8192)
      data += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return `data:image/webp;base64,${btoa(data)}`;
  });
  const response = await fetch('/_/sidekick/build?flags=sidekick-build', {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ownerId, sidekick, taskId, command, card, captures }),
    signal,
  });
  if (!response.ok || !response.body) throw Error('Hosted build unavailable');
  yield* meter.steps(job, response.body, signal);
}

export async function layout(
  spec: RingSpec,
  site: ResolvedSidekickRef,
  source: string,
  signal: AbortSignal,
): Promise<Extract<BuildStep, { kind: 'place' }>> {
  const ctx = ringContext(spec);
  const { ts0, s, u } = site.pos;
  const groundH = Array.from({ length: 256 }, (_, i) =>
    heightAt(ctx, ts0, s + 2 * (i % 16), u + 2 * Math.floor(i / 16)),
  );
  const result = await runLayoutScript(
    {
      source,
      input: {
        site: {
          footprintM: [32, 32],
          colsS: 16,
          colsU: 16,
          gridM: 2,
          stepHM: 1.5,
          seed: Number(spec.seed & 0xffffffffn),
          groundH,
          waterCells: groundH.map((h) => h <= ctx.waterLevelM),
        },
        catalog: BUILDING_PART_KINDS.map((kind) => ({ kind, materials: 3 })),
        numbers: {},
      },
    },
    { signal },
  );
  if (!result.ok) throw Error(result.message);
  return { kind: 'place', at: site.ref, blueprint: result.blueprint };
}
