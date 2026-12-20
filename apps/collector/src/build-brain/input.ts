import { type BuildStep, isBuildStep } from '@arcward/core';

// Wire vocabulary of apps/web/src/sidekick/context. Validate even aliased lines:
// the client card builder isn't a trust boundary for a public endpoint.
const pose = /^ring-\d{1,4} player-\d{1,4}: (walk|fly), yaw -?\d{1,3} deg$/;
const agent = /^agent-\d{1,4}: (walk|fly), (idle|running|stuck|blocked)$/;
const contact =
  /^(landmark|agent|player|cairn|echo_stone|thermal|acoustic)-\d{1,4}: \d{1,10} m, relative -?\d{1,3} deg$/;
const binding =
  /^(@player|@target|@selected|@place:place-\d{1,4}|feature:feature-\d{1,4}): \d{1,6} m circle, (grass|sand|rock|snow|water|foundation|unknown), slope \d{1,2} deg(, (peak|ridge|canyon|basin|vista|shore|waterfall))?(, build \d{1,5}(?:\.\d)?x\d{1,5}(?:\.\d)?x\d{1,5}(?:\.\d)? m, \d{1,5} parts?)?$/;
const dig = 'terrain.dig, terrain.fill, terrain.flatten, terrain.smooth: reshape a bound area';

function bindings(card: string) {
  if (card.length > 1200) return null;
  const [first, second, ...rest] = card.split('\n');
  if (!pose.test(first ?? '') || !agent.test(second ?? '')) return null;
  const refs = new Set<string>(['@player']);
  for (const line of rest) {
    if (line === dig || contact.test(line)) continue;
    const match = binding.exec(line);
    if (!match?.[1] || (match[1] === '@selected') !== Boolean(match[4])) return null;
    refs.add(match[1]);
  }
  return refs;
}

// Only small inline still WebPs. Never let a supplied URL trigger a fetch.
function webp(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length > 256 * 1024 ||
    !value.startsWith('data:image/webp;base64,')
  )
    return false;
  try {
    const data = atob(value.slice(23));
    return (
      data.startsWith('RIFF') &&
      data.slice(8, 16).match(/^WEBPVP8[ LX]$/) !== null &&
      !data.includes('ANIM')
    );
  } catch {
    return false;
  }
}

export interface Plan {
  command: string;
  card: string;
  captures: string[];
  refs: Set<string>;
  tools: Set<BuildStep['kind']>;
}

export function parsePlan(raw: Record<string, unknown>, solo: boolean): Plan | null {
  if (
    Object.keys(raw).some(
      (key) => !['ownerId', 'sidekick', 'taskId', 'command', 'card', 'captures'].includes(key),
    )
  )
    return null;
  const { taskId, command, card, captures = [] } = raw;
  if (
    typeof taskId !== 'string' ||
    !/^[\w:.-]{1,128}$/.test(taskId) ||
    typeof command !== 'string' ||
    !command.trim() ||
    command.length > 1024
  )
    return null;
  // Select capabilities before reading any world context. Save and modify
  // require explicit intent; a check capture can only refine the selection.
  const tools = new Set<BuildStep['kind']>();
  if (/\bsave\b/i.test(command)) tools.add('save');
  if (/\b(modify|change|rotate|swap|remove|taller|shorter|wider|fix|refine)\b/i.test(command))
    tools.add('modify');
  if (!tools.size || /\b(build|place|create|construct)\b/i.test(command)) {
    tools.add('place');
    tools.add('layout_script');
  }
  if (
    !Array.isArray(captures) ||
    captures.length > 2 ||
    (captures.length && !solo) ||
    !captures.every(webp)
  )
    return null;
  const refs = typeof card === 'string' ? bindings(card) : null;
  if (typeof card !== 'string' || !refs) return null;
  if (captures.length) {
    if (!tools.has('modify') || !refs.has('@selected')) return null;
    tools.clear();
    tools.add('modify');
  }
  return { command, card, captures, refs, tools };
}

export function allowedStep(plan: Plan, step: unknown): step is BuildStep {
  if (!isBuildStep(step) || !plan.tools.has(step.kind)) return false;
  switch (step.kind) {
    case 'modify':
      return plan.refs.has(step.target);
    case 'place':
      return plan.refs.has(step.at);
    case 'layout_script':
      return plan.refs.has(step.at) && new TextEncoder().encode(step.source).length <= 24 * 1024;
    case 'save':
      return true;
  }
}
