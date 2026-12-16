// Plain-text operator report formatting (split from `activity.ts`, #7094).
import { type ActivityFormatOptions, collectActivityJoinSpecs } from '../activity-digest.ts';
import { time } from '../format.ts';
import type { ActivityReport } from './types.ts';

/** Plain-text operator report for `pnpm logs activity [--remote]` (supports v1, v2 & v3 payloads). */
export function formatActivityReport(
  r: Readonly<ActivityReport>,
  opts: Readonly<ActivityFormatOptions> = {},
): string {
  const s = r.summary;
  const scopeLabel = r.ringKey ? `ring ${r.ringKey}` : 'all shared worlds';
  const lines: string[] = [
    `Shared world activity (${scopeLabel}, filter: ${r.authorFilter}): ${s.totalOps} total ops (${s.sharedEditsCount} edits, ${s.worldOpsCount} world ops, ${s.activeWorldsCount} active worlds)`,
    `Actors: ${s.humanOps} human ops (${s.distinctHumans} humans) · ${s.agentOps} AI agent ops (${s.distinctAgents} AI agents)`,
  ];

  if (r.agentSummary) {
    const ag = r.agentSummary;
    lines.push(
      `AI & MCP Explorer summary: ${ag.agentSharePct}% of ops · ${ag.distinctAgents} distinct agent(s) across ${ag.agentActiveWorlds} world(s)`,
    );
    if (ag.providers.length > 0) {
      lines.push(
        '',
        'Agent & MCP providers:',
        `${'provider'.padEnd(20)} ${'agents'.padStart(6)} ${'total'.padStart(6)} ${'edits'.padStart(6)} ${'world'.padStart(6)}  last activity`,
      );
      for (const p of ag.providers) {
        const last = p.lastActivityMs > 0 ? time(p.lastActivityMs) : '—';
        lines.push(
          `${p.provider.padEnd(20)} ${String(p.distinctAgents).padStart(6)} ${String(p.totalOps).padStart(6)} ${String(p.sharedEdits).padStart(6)} ${String(p.worldOps).padStart(6)}  ${last}`,
        );
      }
    }
    if (ag.topAgents.length > 0) {
      lines.push(
        '',
        'Top active AI agents:',
        `${'agent'.padEnd(28)} ${'provider'.padEnd(14)} ${'worlds'.padStart(6)} ${'total'.padStart(6)}  last activity`,
      );
      for (const a of ag.topAgents) {
        const last = a.lastActivityMs > 0 ? time(a.lastActivityMs) : '—';
        lines.push(
          `${a.authorId.padEnd(28)} ${a.provider.padEnd(14)} ${String(a.worldsCount).padStart(6)} ${String(a.totalOps).padStart(6)}  ${last}`,
        );
      }
    }
  }

  if (r.habitatBreakdown && r.habitatBreakdown.length > 0) {
    lines.push(
      '',
      'Habitat breakdown:',
      `${'habitat'.padEnd(20)} ${'worlds'.padStart(6)} ${'total'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)}  last activity`,
    );
    for (const h of r.habitatBreakdown) {
      const last = h.lastActivityMs > 0 ? time(h.lastActivityMs) : '—';
      lines.push(
        `${h.habitatLabel.padEnd(20)} ${String(h.worldsCount).padStart(6)} ${String(h.totalOps).padStart(6)} ${String(h.humanOps).padStart(6)} ${String(h.agentOps).padStart(6)}  ${last}`,
      );
    }
  }

  if (r.generatorBreakdown && r.generatorBreakdown.length > 0) {
    lines.push(
      '',
      'Generator breakdown:',
      `${'generator'.padEnd(24)} ${'worlds'.padStart(6)} ${'total'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)}  last activity`,
    );
    for (const g of r.generatorBreakdown) {
      const last = g.lastActivityMs > 0 ? time(g.lastActivityMs) : '—';
      lines.push(
        `${g.generator.padEnd(24)} ${String(g.worldsCount).padStart(6)} ${String(g.totalOps).padStart(6)} ${String(g.humanOps).padStart(6)} ${String(g.agentOps).padStart(6)}  ${last}`,
      );
    }
  }

  if (r.milestoneBreakdown && r.milestoneBreakdown.length > 0) {
    lines.push(
      '',
      'M3/M4/M5/M6 feature breakdown:',
      `${'milestone'.padEnd(42)} ${'ops'.padStart(6)} ${'share'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)} ${'worlds'.padStart(6)}`,
    );
    for (const m of r.milestoneBreakdown) {
      lines.push(
        `${m.label.padEnd(42)} ${String(m.totalOps).padStart(6)} ${`${m.sharePct}%`.padStart(6)} ${String(m.humanOps).padStart(6)} ${String(m.agentOps).padStart(6)} ${String(m.worldsCount).padStart(6)}`,
      );
    }
  }

  if (r.activeWorlds.length > 0) {
    const hasMeta = r.activeWorlds.some((w) => w.generator || w.habitatLabel);
    if (hasMeta) {
      lines.push(
        '',
        'Active shared worlds:',
        `${'ring'.padEnd(24)} ${'generator'.padEnd(20)} ${'habitat'.padEnd(17)} ${'total'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)}  last activity`,
      );
      for (const w of r.activeWorlds) {
        const last = w.lastActivityMs > 0 ? time(w.lastActivityMs) : '—';
        lines.push(
          `${w.ringKey.padEnd(24)} ${(w.generator ?? '—').padEnd(20)} ${(w.habitatLabel ?? '—').padEnd(17)} ${String(w.totalOps).padStart(6)} ${String(w.humanOps).padStart(6)} ${String(w.agentOps).padStart(6)}  ${last}`,
        );
      }
    } else {
      lines.push(
        '',
        'Active shared worlds:',
        `${'ring'.padEnd(24)} ${'total'.padStart(6)} ${'human'.padStart(6)} ${'agent'.padStart(6)} ${'edits'.padStart(6)} ${'world'.padStart(6)}  last activity`,
      );
      for (const w of r.activeWorlds) {
        const last = w.lastActivityMs > 0 ? time(w.lastActivityMs) : '—';
        lines.push(
          `${w.ringKey.padEnd(24)} ${String(w.totalOps).padStart(6)} ${String(w.humanOps).padStart(6)} ${String(w.agentOps).padStart(6)} ${String(w.sharedEdits).padStart(6)} ${String(w.worldOps).padStart(6)}  ${last}`,
        );
      }
    }
  } else {
    lines.push('', 'No active shared worlds match this filter.');
  }

  if (r.entries.length > 0) {
    lines.push(
      '',
      `Recent activity (${r.entries.length}):`,
      `${'time'.padEnd(19)} ${'actor'.padEnd(6)} ${'ring'.padEnd(22)} ${'source'.padEnd(12)} ${'action'.padEnd(28)} author`,
    );
    for (const e of r.entries) {
      const ts = e.createdAt > 0 ? time(e.createdAt) : '—';
      const role = e.authorType === 'agent' ? 'AI' : 'HUMAN';
      lines.push(
        `${ts.padEnd(19)} ${role.padEnd(6)} ${e.ringKey.padEnd(22)} ${e.source.padEnd(12)} ${e.summary.padEnd(28)} ${e.authorId}`,
      );
    }
  } else {
    lines.push('', 'No recent activity entries found.');
  }

  if (opts.joinCmd) {
    const joins = collectActivityJoinSpecs(r, opts.origin);
    lines.push('', 'Shared /w/ join URLs & MCP Explorer CLI commands:');
    if (joins.length > 0) {
      for (const j of joins) {
        lines.push(`  [${j.ringKey}]`);
        lines.push(`    URL: ${j.sharedUrl}`);
        lines.push(`    CLI: ${j.cliCommand}`);
      }
    } else {
      lines.push('  No valid ring keys available for join commands.');
    }
  }

  return lines.join('\n');
}
