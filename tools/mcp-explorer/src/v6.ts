// Remote Headless MCP v6 CLI helpers (`brief` & `compare-live`):
//   - `brief --url <endpoint> --ring <name> [--json]` (reads `arcward://world/{ringKey}/expedition-brief`)
//   - `compare-live --url <endpoint> [--generators a,b,c] [--ring <name>] [--ends rim|caps] [--bands <n>] [--json]`
//     (invokes the 16th tool `compare_world_generators` in ONE round-trip)
// Zero third-party dependencies; runs natively on Node 22+.
import type { ArcwardMcpClient, McpServerInfo, RingPos } from './client.ts';

export const MAX_COMPARE_LIVE_GENERATORS = 6;

export interface ExpeditionBriefReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly ringKey: string;
  readonly uri: string;
  readonly mimeType: string;
  readonly markdown: string;
}

export interface LiveGeneratorComparisonRow {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly ends: string;
  readonly bands: number;
  readonly supportsEnds: readonly string[];
  readonly sampleCount: number;
  readonly minH: number;
  readonly maxH: number;
  readonly meanH: number;
  readonly reliefM: number;
  readonly landFraction: number;
  readonly waterFraction: number;
  readonly safePos: RingPos;
  readonly stripStatus: string;
  readonly optionBSafe: boolean;
  readonly launchUrl: string;
}

export interface LiveGeneratorComparisonReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly ringKey: string;
  readonly requestedEnds: string | null;
  readonly requestedBands: number | null;
  readonly count: number;
  readonly comparisons: readonly LiveGeneratorComparisonRow[];
}

export interface CompareLiveOptions {
  readonly generators?: readonly string[];
  readonly ringKey?: string;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
}

function asObj(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function asNum(raw: unknown, fallback = 0): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
}

function asStr(raw: unknown, fallback = ''): string {
  return typeof raw === 'string' ? raw : fallback;
}

function parseRingPos(raw: unknown): RingPos {
  const o = asObj(raw);
  return {
    ts0: Math.trunc(asNum(o?.ts0, 0)),
    s: asNum(o?.s, 0),
    u: asNum(o?.u, 0),
    h: asNum(o?.h, 0),
  };
}

/** Parses a comma-separated `--generators a,b,c` list (`1..6` non-empty IDs). */
export function parseGeneratorsCsv(raw: string): string[] {
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (parts.length === 0 || parts.length > MAX_COMPARE_LIVE_GENERATORS) {
    throw new RangeError(
      `--generators must specify between 1 and ${MAX_COMPARE_LIVE_GENERATORS} comma-separated generator IDs`,
    );
  }
  return parts;
}

/** Fetches the 1-page LLM-ready expedition brief via `resources/read` (`arcward://world/{ringKey}/expedition-brief`). */
export async function fetchExpeditionBrief(
  client: ArcwardMcpClient,
  ringKey: string,
): Promise<ExpeditionBriefReport> {
  const trimmedRing = ringKey.trim();
  if (!trimmedRing) {
    throw new RangeError('brief requires a non-empty --ring <name>');
  }
  const init = await client.initialize();
  const uri = `arcward://world/${encodeURIComponent(trimmedRing)}/expedition-brief`;
  const contents = await client.readResource(uri);
  const first = contents[0];
  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    ringKey: trimmedRing,
    uri: first?.uri ?? uri,
    mimeType: first?.mimeType ?? 'text/markdown',
    markdown: first?.text ?? '',
  };
}

/** Invokes Remote MCP v6's 16th tool `compare_world_generators` in a single round-trip. */
export async function fetchLiveGeneratorComparison(
  client: ArcwardMcpClient,
  opts: Readonly<CompareLiveOptions> = {},
): Promise<LiveGeneratorComparisonReport> {
  const init = await client.initialize();
  const args: Record<string, unknown> = {
    ...(opts.generators && opts.generators.length > 0 ? { generators: [...opts.generators] } : {}),
    ...(opts.ringKey?.trim() ? { ringKey: opts.ringKey.trim() } : {}),
    ...(opts.ends ? { ends: opts.ends } : {}),
    ...(opts.bands !== undefined ? { bands: opts.bands } : {}),
  };
  const res = await client.callTool<Record<string, unknown>>('compare_world_generators', args);
  const sc = res.structuredContent;
  const rawList = Array.isArray(sc.comparisons) ? sc.comparisons : [];
  const comparisons: LiveGeneratorComparisonRow[] = rawList
    .map((item) => asObj(item))
    .filter((o): o is Record<string, unknown> => o !== null)
    .map((o) => ({
      id: asStr(o.id),
      label: asStr(o.label),
      summary: asStr(o.summary),
      ends: asStr(o.ends, 'rim'),
      bands: Math.trunc(asNum(o.bands, 1)),
      supportsEnds: Array.isArray(o.supportsEnds)
        ? o.supportsEnds.filter((v): v is string => typeof v === 'string')
        : [],
      sampleCount: Math.trunc(asNum(o.sampleCount, 0)),
      minH: asNum(o.minH, 0),
      maxH: asNum(o.maxH, 0),
      meanH: asNum(o.meanH, 0),
      reliefM: asNum(o.reliefM, 0),
      landFraction: asNum(o.landFraction, 0),
      waterFraction: asNum(o.waterFraction, 0),
      safePos: parseRingPos(o.safePos),
      stripStatus: asStr(o.stripStatus, 'continuous'),
      optionBSafe: o.optionBSafe !== false,
      launchUrl: asStr(o.launchUrl),
    }));

  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    ringKey: asStr(sc.ringKey, opts.ringKey ?? 'amber-hollow'),
    requestedEnds: typeof sc.requestedEnds === 'string' ? sc.requestedEnds : null,
    requestedBands: typeof sc.requestedBands === 'number' ? sc.requestedBands : null,
    count: Math.trunc(asNum(sc.count, comparisons.length)),
    comparisons,
  };
}

export function formatExpeditionBrief(
  report: Readonly<ExpeditionBriefReport>,
  json = false,
): string {
  if (json) return JSON.stringify(report, null, 2);
  return report.markdown.trimEnd();
}

export function formatLiveGeneratorComparison(
  report: Readonly<LiveGeneratorComparisonReport>,
  json = false,
): string {
  if (json) return JSON.stringify(report, null, 2);
  const lines: string[] = [
    `Arcward Live Generator Comparison — ring=${report.ringKey} (${report.count} biomes)`,
    `Server: ${report.serverInfo.name} v${report.serverInfo.version}`,
    '',
    `${'generator'.padEnd(22)} ${'geom'.padEnd(9)} ${'relief'.padStart(8)} ${'min..max m'.padStart(16)} ${'land'.padStart(6)} ${'water'.padStart(6)}  safePos (Option B)`,
  ];

  for (const c of report.comparisons) {
    const geom = c.ends === 'caps' ? `caps/${c.bands}b` : 'rim';
    const relief = `${c.reliefM.toFixed(0)}m`;
    const range = `${c.minH.toFixed(0)}..${c.maxH.toFixed(0)}`;
    const landPct = `${Math.round(c.landFraction * 100)}%`;
    const waterPct = `${Math.round(c.waterFraction * 100)}%`;
    const p = c.safePos;
    const safeTag = c.optionBSafe ? c.stripStatus : 'window';
    const posStr = `ts0=${p.ts0} s=${p.s.toFixed(1)} u=${p.u.toFixed(1)} h=${p.h.toFixed(1)} [${safeTag}]`;
    lines.push(
      `${c.id.padEnd(22)} ${geom.padEnd(9)} ${relief.padStart(8)} ${range.padStart(16)} ${landPct.padStart(6)} ${waterPct.padStart(6)}  ${posStr}`,
    );
  }

  if (report.comparisons.some((c) => c.launchUrl.length > 0)) {
    lines.push('', 'Launch URLs:');
    for (const c of report.comparisons) {
      if (c.launchUrl) {
        lines.push(`  - ${c.id}: ${c.launchUrl}`);
      }
    }
  }

  return lines.join('\n');
}
