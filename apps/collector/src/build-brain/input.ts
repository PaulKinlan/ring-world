import { type BuildStep, isBuildStep } from '@arcward/core';

// Wire vocabulary of apps/web/src/sidekick/context. Validate even aliased lines:
// the client card builder isn't a trust boundary for a public endpoint.
const pose = /^ring-\d{1,4} player-\d{1,4}: (walk|fly), yaw -?\d{1,3} deg$/;
const agent = /^agent-\d{1,4}: (walk|fly), (idle|running|stuck|blocked)$/;
const contact =
  /^(landmark|agent|player|cairn|echo_stone|thermal|acoustic)-\d{1,4}: \d{1,10} m, relative -?\d{1,3} deg$/;
const binding =
  /^(@player|@target|@selected|@place:place-\d{1,4}|feature:feature-\d{1,4}): \d{1,6} m circle, (grass|sand|rock|snow|water|foundation|unknown), slope \d{1,2} deg(, (peak|ridge|canyon|basin|vista|shore|waterfall))?(?<summary>, build \d{1,5}(?:\.\d)?x\d{1,5}(?:\.\d)?x\d{1,5}(?:\.\d)? m, \d{1,5} parts?)?$/;
const dig = 'terrain.dig, terrain.fill, terrain.flatten, terrain.smooth: reshape a bound area';

function bindings(card: string) {
  if (card.length > 1200) return null;
  const [first, second, ...rest] = card.split('\n');
  if (!pose.test(first ?? '') || !agent.test(second ?? '')) return null;
  const refs = new Set<string>(['@player']);
  for (const line of rest) {
    if (line === dig || contact.test(line)) continue;
    const match = binding.exec(line);
    if (!match?.[1] || (match[1] === '@selected') !== Boolean(match.groups?.summary)) return null;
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
    if (!data.startsWith('RIFF') || data.slice(8, 12) !== 'WEBP' || btoa(data) !== value.slice(23))
      return false;
    const bytes = new DataView(Uint8Array.from(data, (ch) => ch.charCodeAt(0)).buffer);
    if (bytes.getUint32(4, true) + 8 !== data.length) return false;
    // Skip only structural/alpha chunks. No EXIF, text, animation or
    // trailing payload. Check the actual coded dimensions, not only VP8X.
    for (let offset = 12; offset < data.length; ) {
      const kind = data.slice(offset, offset + 4);
      const size = bytes.getUint32(offset + 4, true);
      const start = offset + 8;
      offset = start + size + (size % 2);
      if (kind === 'ALPH') continue;
      if (kind === 'VP8X' && size === 10 && (bytes.getUint8(start) & ~16) === 0) continue;
      if (offset !== data.length) return false;
      if (kind === 'VP8 ' && size >= 10 && data.slice(start + 3, start + 6) === '\x9d\x01\x2a') {
        const width = bytes.getUint16(start + 6, true) & 0x3fff;
        const height = bytes.getUint16(start + 8, true) & 0x3fff;
        return width > 0 && width <= 512 && height > 0 && height <= 512;
      }
      if (kind === 'VP8L' && size >= 5 && bytes.getUint8(start) === 47) {
        const bits = bytes.getUint32(start + 1, true);
        return (bits & 0x3fff) < 512 && ((bits >>> 14) & 0x3fff) < 512;
      }
      return false;
    }
    return false;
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
