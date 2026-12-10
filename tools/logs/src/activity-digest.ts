// M3/M4/M5/M6 Observatory Digest, strict-ring-key `/w/` + `mcp-explorer` CLI join command
// builder, and GitHub-Flavored Markdown formatter for `pnpm logs activity` v3.
// Zero third-party dependencies.
import type {
  ActivityEntry,
  ActivityHabitatType,
  ActivityReport,
  ActivityWorldRow,
} from './activity.ts';
import { DEFAULT_REMOTE_URL } from './args.ts';
import { time } from './format.ts';

export type ActivityMilestoneId =
  | 'm3-living-world'
  | 'm4-shared-transit'
  | 'm5-survival-building'
  | 'm6-orbital-mcp';

export interface ActivityMilestoneStat {
  readonly milestone: ActivityMilestoneId;
  readonly label: string;
  readonly totalOps: number;
  readonly humanOps: number;
  readonly agentOps: number;
  readonly sharePct: number;
  readonly worldsCount: number;
  readonly lastActivityMs: number;
}

export interface ActivityJoinSpec {
  readonly ringKey: string;
  readonly sharedUrl: string;
  readonly cliCommand: string;
  readonly generator?: string;
  readonly habitatType?: ActivityHabitatType;
}

export interface ActivityFormatOptions {
  readonly joinCmd?: boolean;
  readonly origin?: string;
}

const VALID_ORIGIN_RE = /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i;
const STRICT_RING_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const VALID_GEN_RE = /^[a-z0-9][a-z0-9-]{0,47}$/i;

export const ACTIVITY_MILESTONE_LABELS: Readonly<Record<ActivityMilestoneId, string>> = {
  'm3-living-world': 'M3 Living World (fauna/ecology/caves)',
  'm4-shared-transit': 'M4 Shared Worlds & Transit (/w/ & transit)',
  'm5-survival-building': 'M5 Survival, Building & Digging',
  'm6-orbital-mcp': 'M6 System Space, Orbital & MCP',
};

const MILESTONE_ORDER: readonly ActivityMilestoneId[] = [
  'm3-living-world',
  'm4-shared-transit',
  'm5-survival-building',
  'm6-orbital-mcp',
];

const M6_RE =
  /\b(orbital|system[-_ ]?space|launch|gantry|jump[-_ ]?gate|builders[-_ ]?gate|mcp|webmcp|starship|docking|rim[-_ ]?port|axial|mirror)\b/i;
const M5_RE =
  /\b(build|dig|digging|excavat\w*|carve|voxel|survival|shelter|hearth|forag\w*|craft|workbench|enclosure|beacon[-_ ]?mount)\b/i;
const M3_RE =
  /\b(fauna|ecology|cave|caves|flora|migration|flock|wildlife|canopy|reef|cenote|sea[-_ ]?stack|waterfall|biome|glory)\b/i;

function sanitizeOrigin(raw: string | undefined | null): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (VALID_ORIGIN_RE.test(trimmed)) return trimmed;
  }
  return DEFAULT_REMOTE_URL;
}

/** Strict ring-key guard rejecting `..`, `:`, slashes, whitespace, and shell metacharacters. */
export function isStrictObservatoryRingKey(raw: string | undefined | null): boolean {
  if (typeof raw !== 'string') return false;
  const k = raw.trim();
  if (!k || k.includes('..') || k.includes(':')) return false;
  return STRICT_RING_KEY_RE.test(k);
}

/** Classifies a single activity entry into M3, M4, M5, or M6 feature buckets. */
export function classifyActivityMilestone(entry: Readonly<ActivityEntry>): ActivityMilestoneId {
  const haystack = `${entry.kind} ${entry.action} ${entry.summary}`.toLowerCase();
  if (M6_RE.test(haystack)) return 'm6-orbital-mcp';
  if (M5_RE.test(haystack)) return 'm5-survival-building';
  if (M3_RE.test(haystack)) return 'm3-living-world';
  return 'm4-shared-transit';
}

/** Aggregates recent activity entries into an M3/M4/M5/M6 feature breakdown. */
export function buildMilestoneBreakdown(
  entries: readonly ActivityEntry[],
): readonly ActivityMilestoneStat[] {
  if (entries.length === 0) return [];
  const buckets = new Map<
    ActivityMilestoneId,
    {
      totalOps: number;
      humanOps: number;
      agentOps: number;
      worlds: Set<string>;
      lastActivityMs: number;
    }
  >();

  for (const e of entries) {
    const id = classifyActivityMilestone(e);
    let cur = buckets.get(id);
    if (!cur) {
      cur = { totalOps: 0, humanOps: 0, agentOps: 0, worlds: new Set(), lastActivityMs: 0 };
      buckets.set(id, cur);
    }
    cur.totalOps += 1;
    if (e.authorType === 'agent') cur.agentOps += 1;
    else cur.humanOps += 1;
    cur.worlds.add(e.ringKey);
    if (e.createdAt > cur.lastActivityMs) cur.lastActivityMs = e.createdAt;
  }

  const total = entries.length;
  const out: ActivityMilestoneStat[] = [];
  for (const id of MILESTONE_ORDER) {
    const cur = buckets.get(id);
    if (!cur) continue;
    out.push({
      milestone: id,
      label: ACTIVITY_MILESTONE_LABELS[id],
      totalOps: cur.totalOps,
      humanOps: cur.humanOps,
      agentOps: cur.agentOps,
      sharePct: Math.round((cur.totalOps / total) * 1000) / 10,
      worldsCount: cur.worlds.size,
      lastActivityMs: cur.lastActivityMs,
    });
  }
  return out;
}

/**
 * Builds canonical `/w/<ringKey>?flags=shared-edits,live-presence` URL and `tools/mcp-explorer`
 * CLI join command for a world row or explicit ring key (rejecting `..` and `:`).
 */
export function buildActivityJoinSpec(
  world: Pick<ActivityWorldRow, 'ringKey' | 'generator' | 'habitatType'>,
  origin?: string | null,
): ActivityJoinSpec | null {
  const key = world.ringKey.trim();
  if (!isStrictObservatoryRingKey(key)) return null;

  const base = sanitizeOrigin(origin);
  const rawGen = typeof world.generator === 'string' ? world.generator.trim().toLowerCase() : '';
  const safeGen = rawGen && rawGen !== 'ring-v1' && VALID_GEN_RE.test(rawGen) ? rawGen : null;
  const isOptionB = world.habitatType === 'oneill-option-b';
  const isOptionA = world.habitatType === 'oneill-option-a';

  const params = new URLSearchParams();
  params.set('flags', 'shared-edits,live-presence');
  if (safeGen) params.set('gen', safeGen);
  if (isOptionB) {
    params.set('ends', 'caps');
    params.set('bands', '6');
  } else if (isOptionA) {
    params.set('ends', 'caps');
    params.set('bands', '1');
  }

  const sharedUrl = `${base}/w/${encodeURIComponent(key)}?${params.toString().replace(/%2C/g, ',')}`;

  const cliParts = [
    'node tools/mcp-explorer/src/cli.ts explore',
    `--url ${base}/mcp`,
    `--ring ${key}`,
    '--agent explorer',
    '--steps 6',
    '--leave-beacon',
  ];
  if (safeGen) cliParts.push(`--generator ${safeGen}`);
  if (isOptionB) {
    cliParts.push('--ends caps', '--bands 6', '--avoid-windows');
  } else if (isOptionA) {
    cliParts.push('--ends caps', '--bands 1');
  }

  return {
    ringKey: key,
    sharedUrl,
    cliCommand: cliParts.join(' '),
    ...(safeGen ? { generator: safeGen } : {}),
    ...(world.habitatType ? { habitatType: world.habitatType } : {}),
  };
}

/** Collects strict-validated join specs for active worlds (or explicit filtered `--ring`). */
export function collectActivityJoinSpecs(
  report: Readonly<ActivityReport>,
  origin?: string | null,
): readonly ActivityJoinSpec[] {
  const seen = new Set<string>();
  const specs: ActivityJoinSpec[] = [];

  for (const w of report.activeWorlds) {
    if (seen.has(w.ringKey)) continue;
    const spec = buildActivityJoinSpec(w, origin);
    if (spec) {
      seen.add(w.ringKey);
      specs.push(spec);
    }
  }
  if (specs.length === 0 && report.ringKey) {
    const spec = buildActivityJoinSpec({ ringKey: report.ringKey }, origin);
    if (spec) specs.push(spec);
  }
  return specs;
}

function escapeMdCell(raw: string): string {
  return raw
    .replace(/[\r\n]+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

/** Formats a GitHub-Flavored Markdown observatory digest for human & AI agent handoffs. */
export function formatActivityMarkdown(
  r: Readonly<ActivityReport>,
  opts: Readonly<ActivityFormatOptions> = {},
): string {
  const s = r.summary;
  const scopeLabel = r.ringKey ? `ring \`${r.ringKey}\`` : 'all shared worlds';
  const milestones = r.milestoneBreakdown ?? buildMilestoneBreakdown(r.entries);
  const lines: string[] = [
    `# Arcward Shared-World Observatory Digest`,
    '',
    `- **Scope:** ${scopeLabel} (filter: \`${r.authorFilter}\`, db: \`${r.db}\`)`,
    `- **Totals:** ${s.totalOps} ops (${s.sharedEditsCount} shared edits, ${s.worldOpsCount} world ops) across ${s.activeWorldsCount} active world(s)`,
    `- **Actors:** ${s.humanOps} human ops (${s.distinctHumans} humans) · ${s.agentOps} AI agent ops (${s.distinctAgents} AI agents)`,
  ];

  if (r.agentSummary) {
    const ag = r.agentSummary;
    lines.push(
      `- **AI & MCP Share:** ${ag.agentSharePct}% of ops · ${ag.distinctAgents} distinct agent(s) across ${ag.agentActiveWorlds} world(s)`,
    );
  }

  if (milestones.length > 0) {
    lines.push(
      '',
      '## M3/M4/M5/M6 Feature Activity Breakdown',
      '',
      '| Milestone | Ops | Share | Human | AI | Worlds |',
      '| --- | ---: | ---: | ---: | ---: | ---: |',
    );
    for (const m of milestones) {
      lines.push(
        `| ${escapeMdCell(m.label)} | ${m.totalOps} | ${m.sharePct}% | ${m.humanOps} | ${m.agentOps} | ${m.worldsCount} |`,
      );
    }
  }

  if (r.activeWorlds.length > 0) {
    lines.push(
      '',
      '## Active Shared Worlds',
      '',
      '| Ring | Generator | Habitat | Ops | Human | AI | Join `/w/` URL |',
      '| --- | --- | --- | ---: | ---: | ---: | --- |',
    );
    for (const w of r.activeWorlds) {
      const join = buildActivityJoinSpec(w, opts.origin);
      const urlCell = join ? `\`${join.sharedUrl}\`` : '—';
      lines.push(
        `| \`${escapeMdCell(w.ringKey)}\` | ${escapeMdCell(w.generator ?? '—')} | ${escapeMdCell(w.habitatLabel ?? '—')} | ${w.totalOps} | ${w.humanOps} | ${w.agentOps} | ${urlCell} |`,
      );
    }
  } else {
    lines.push('', '_No active shared worlds match this filter._');
  }

  if (opts.joinCmd) {
    const joins = collectActivityJoinSpecs(r, opts.origin);
    lines.push('', '## Human & AI Agent Join Commands', '');
    if (joins.length > 0) {
      for (const j of joins) {
        lines.push(`### \`${escapeMdCell(j.ringKey)}\``);
        lines.push(`- **Shared World URL:** ${j.sharedUrl}`);
        lines.push('```bash', j.cliCommand, '```', '');
      }
      if (lines[lines.length - 1] === '') lines.pop();
    } else {
      lines.push('_No valid ring keys available for join commands._');
    }
  }

  if (r.entries.length > 0) {
    lines.push(
      '',
      `## Recent Activity (${r.entries.length})`,
      '',
      '| Time | Actor | Milestone | Ring | Summary | Author |',
      '| --- | --- | --- | --- | --- | --- |',
    );
    for (const e of r.entries) {
      const ts = e.createdAt > 0 ? time(e.createdAt) : '—';
      const role = e.authorType === 'agent' ? 'AI' : 'HUMAN';
      const ms = classifyActivityMilestone(e).slice(0, 2).toUpperCase();
      lines.push(
        `| ${escapeMdCell(ts)} | ${role} | ${ms} | \`${escapeMdCell(e.ringKey)}\` | ${escapeMdCell(e.summary)} | \`${escapeMdCell(e.authorId)}\` |`,
      );
    }
  } else {
    lines.push('', '_No recent activity entries found._');
  }

  return lines.join('\n');
}
