// MCP Explorer CLI v11 Parity helpers:
//   - 26/26 curated built-in WASM world generator discovery (Object.hasOwn-safe + 27+ fallback)
//   - Signed-coordinate `/w/<ring>/<sector>/<x>,<y>` URL preservation (incl. negative x/y)
//   - Hosted `GET /health` + `GET /mcp` discovery health report (`health` subcommand)
// Zero third-party dependencies; runs natively on Node 22+.
import type { ArcwardMcpClient, McpDiscoveryInfo } from './client.ts';

export interface CliGeneratorProfile {
  readonly id: string;
  readonly archetype: string;
  readonly wasmAccelerated: boolean;
  readonly curated: boolean;
}

export const CLI_CURATED_WASM_GENERATORS: Readonly<
  Record<string, Omit<CliGeneratorProfile, 'curated'>>
> = {
  'ring-v1': { id: 'ring-v1', archetype: 'classic-ringworld', wasmAccelerated: true },
  'oneill-habitat-v1': {
    id: 'oneill-habitat-v1',
    archetype: 'oneill-continuous',
    wasmAccelerated: true,
  },
  'oneill-banded-v1': {
    id: 'oneill-banded-v1',
    archetype: 'oneill-option-b',
    wasmAccelerated: true,
  },
  'archipelago-v1': { id: 'archipelago-v1', archetype: 'oceanic-islands', wasmAccelerated: true },
  'canyon-rift-v1': { id: 'canyon-rift-v1', archetype: 'arid-canyon', wasmAccelerated: true },
  'alpine-fjord-v1': { id: 'alpine-fjord-v1', archetype: 'alpine-glacial', wasmAccelerated: true },
  'terraced-garden-v1': {
    id: 'terraced-garden-v1',
    archetype: 'cultivated-terraces',
    wasmAccelerated: true,
  },
  'volcanic-caldera-v1': {
    id: 'volcanic-caldera-v1',
    archetype: 'volcanic-basalt',
    wasmAccelerated: true,
  },
  'coral-atoll-v1': { id: 'coral-atoll-v1', archetype: 'tropical-atoll', wasmAccelerated: true },
  'desert-dunes-v1': { id: 'desert-dunes-v1', archetype: 'erg-desert', wasmAccelerated: true },
  'glacial-icecap-v1': {
    id: 'glacial-icecap-v1',
    archetype: 'polar-icecap',
    wasmAccelerated: true,
  },
  'fist-of-god-v1': {
    id: 'fist-of-god-v1',
    archetype: 'impact-megastructure',
    wasmAccelerated: true,
  },
  'karst-towers-v1': { id: 'karst-towers-v1', archetype: 'karst-spires', wasmAccelerated: true },
  'braided-delta-v1': {
    id: 'braided-delta-v1',
    archetype: 'alluvial-delta',
    wasmAccelerated: true,
  },
  'mesa-buttes-v1': { id: 'mesa-buttes-v1', archetype: 'tableland-buttes', wasmAccelerated: true },
  'basalt-columns-v1': {
    id: 'basalt-columns-v1',
    archetype: 'columnar-basalt',
    wasmAccelerated: true,
  },
  'salt-flats-v1': { id: 'salt-flats-v1', archetype: 'evaporite-playa', wasmAccelerated: true },
  'cloud-forest-v1': {
    id: 'cloud-forest-v1',
    archetype: 'montane-rainforest',
    wasmAccelerated: true,
  },
  'badlands-hoodoos-v1': {
    id: 'badlands-hoodoos-v1',
    archetype: 'eroded-badlands',
    wasmAccelerated: true,
  },
  'glacial-lagoons-v1': {
    id: 'glacial-lagoons-v1',
    archetype: 'proglacial-lagoons',
    wasmAccelerated: true,
  },
  'sea-stacks-v1': { id: 'sea-stacks-v1', archetype: 'coastal-stacks', wasmAccelerated: true },
  'limestone-cenotes-v1': {
    id: 'limestone-cenotes-v1',
    archetype: 'subterranean-cenotes',
    wasmAccelerated: true,
  },
  'mangrove-deltas-v1': {
    id: 'mangrove-deltas-v1',
    archetype: 'tidal-mangroves',
    wasmAccelerated: true,
  },
  'obsidian-steppes-v1': {
    id: 'obsidian-steppes-v1',
    archetype: 'volcanic-steppe',
    wasmAccelerated: true,
  },
  'bioluminescent-fjords-v1': {
    id: 'bioluminescent-fjords-v1',
    archetype: 'bioluminescent-fjord',
    wasmAccelerated: true,
  },
  'redwood-calderas-v1': {
    id: 'redwood-calderas-v1',
    archetype: 'giant-redwood-caldera',
    wasmAccelerated: true,
  },
};

/** Prototype-safe check for whether `id` is one of the 26 curated built-in WASM generators. */
export function hasCuratedCliGenerator(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const key = id.trim().toLowerCase();
  return key.length > 0 && Object.hasOwn(CLI_CURATED_WASM_GENERATORS, key);
}

/** Resolves a curated built-in generator profile (26/26) or a deterministic neutral 27+ fallback. */
export function resolveCliGeneratorInfo(id: string | null | undefined): CliGeneratorProfile {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (key.length > 0 && Object.hasOwn(CLI_CURATED_WASM_GENERATORS, key)) {
    const found = CLI_CURATED_WASM_GENERATORS[key];
    if (found) return { ...found, curated: true };
  }
  return {
    id: key || 'ring-v1',
    archetype: 'custom-worldgen',
    wasmAccelerated: false,
    curated: false,
  };
}

const SAFE_COORD_SEGMENT_RE = /^(?:-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?|[a-z0-9][a-z0-9._,-]{0,47})$/i;
const SAFE_RING_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const COMMIT_SHA_RE = /^[a-f0-9]{7,40}$/i;
const GITHUB_COMMIT_URL_RE =
  /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/commit\/[a-f0-9]{7,40}$/i;

/**
 * Preserves up to 2 safe canonical coordinate segments (`/<sector>` or `/<sector>/<x>,<y>`,
 * including signed negative decimal `x`/`y` like `-2.5,1` and `-127.501,-11.763`) while strictly
 * blocking `..`, `--`, control characters, `> 48` char segments, and `> 2` segments.
 */
export function extractSafeCliCoordinateTail(pathname: string | undefined | null): string {
  if (typeof pathname !== 'string') return '';
  const cleanPath = pathname.trim().split(/[?#]/, 1)[0] ?? '';
  const m = /^\/(?:r|w)\/[^/]+(\/.*)$/i.exec(cleanPath);
  if (!m?.[1]) return '';
  const rawSegments = m[1].split('/').filter((s) => s.length > 0);
  if (rawSegments.length === 0 || rawSegments.length > 2) return '';
  const normalized: string[] = [];
  for (const seg of rawSegments) {
    let decoded = seg;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return '';
    }
    const trimmed = decoded.trim();
    if (
      !trimmed ||
      trimmed.length > 48 ||
      trimmed === '.' ||
      trimmed === '..' ||
      trimmed.includes('..') ||
      trimmed.includes('--')
    ) {
      return '';
    }
    if (!SAFE_COORD_SEGMENT_RE.test(trimmed)) return '';
    normalized.push(encodeURIComponent(trimmed).replace(/%2C/gi, ','));
  }
  return normalized.length > 0 ? `/${normalized.join('/')}` : '';
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += raw[i];
    }
  }
  return out;
}

/** Builds a canonical signed-coordinate `/w/<ring>[/<sector>/<x>,<y>]` join URL cleanly. */
export function buildSignedCliSharedWorldUrl(input: {
  readonly origin?: string | null;
  readonly ringKey: string;
  readonly pathname?: string | null;
  readonly search?: string | null;
  readonly hash?: string | null;
}): string | null {
  if (!input || typeof input.ringKey !== 'string') return null;
  const slug = input.ringKey.trim().toLowerCase();
  if (!SAFE_RING_SLUG_RE.test(slug)) return null;
  let base = 'https://arcward.app';
  if (typeof input.origin === 'string' && input.origin.trim().length > 0) {
    try {
      const parsed = new URL(input.origin.trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        base = parsed.origin;
      }
    } catch {
      // Keep default origin.
    }
  }
  const tail = extractSafeCliCoordinateTail(input.pathname);
  const rawSearch = typeof input.search === 'string' ? stripControlChars(input.search).trim() : '';
  const cleanSearch = rawSearch.replace(/^\?/, '').split('#', 1)[0] ?? '';
  const qs = cleanSearch.length > 0 ? `?${cleanSearch}` : '';
  const hash =
    typeof input.hash === 'string' && input.hash.startsWith('#') && !hasControlChar(input.hash)
      ? input.hash
      : '';
  return `${base}/w/${encodeURIComponent(slug)}${tail}${qs}${hash}`;
}

export interface HostedHealthPayload {
  readonly ok: boolean;
  readonly status: 'ok' | 'degraded';
  readonly env: string | null;
  readonly isolation: string | null;
  readonly commit: string | null;
  readonly shortCommit: string | null;
  readonly commitUrl: string | null;
  readonly branch: string | null;
  readonly builtAt: string | null;
}

function safeStr(v: unknown, maxLen = 128): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = stripControlChars(v).trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
}

/** Strictly parses hosted `GET /health` JSON (`#3699`); returns `null` on malformed inputs. */
export function parseHostedHealthPayload(payload: unknown): HostedHealthPayload | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const rec = payload as Record<string, unknown>;
  const rawOk = own(rec, 'ok');
  if (typeof rawOk !== 'boolean') return null;
  const status = safeStr(own(rec, 'status'), 32);
  if (status !== 'ok' && status !== 'degraded') return null;
  const rawCommit = safeStr(own(rec, 'commit'), 64);
  const commit = rawCommit && COMMIT_SHA_RE.test(rawCommit) ? rawCommit.toLowerCase() : null;
  const rawShort = safeStr(own(rec, 'shortCommit'), 16);
  const shortCommit =
    rawShort && COMMIT_SHA_RE.test(rawShort)
      ? rawShort.toLowerCase()
      : commit
        ? commit.slice(0, 8)
        : null;
  const rawUrl = safeStr(own(rec, 'commitUrl'), 200);
  const commitUrl = rawUrl && GITHUB_COMMIT_URL_RE.test(rawUrl) ? rawUrl : null;
  return {
    ok: rawOk,
    status,
    env: safeStr(own(rec, 'env'), 32),
    isolation: safeStr(own(rec, 'isolation'), 32),
    commit,
    shortCommit,
    commitUrl,
    branch: safeStr(own(rec, 'branch'), 96),
    builtAt: safeStr(own(rec, 'builtAt'), 64),
  };
}

export interface HostedHealthReport {
  readonly endpoint: string;
  readonly healthUrl: string;
  readonly health: HostedHealthPayload | null;
  readonly discovery: McpDiscoveryInfo | null;
  readonly curatedGeneratorCount: number;
}

/** Queries hosted `GET /health` alongside `GET /mcp` capability discovery metadata. */
export async function fetchHostedHealthReport(
  client: Pick<ArcwardMcpClient, 'url' | 'health' | 'discover'>,
): Promise<HostedHealthReport> {
  const healthUrl = new URL('/health', client.url).toString();
  let health: HostedHealthPayload | null = null;
  try {
    health = parseHostedHealthPayload(await client.health());
  } catch {
    health = null;
  }
  let discovery: McpDiscoveryInfo | null = null;
  try {
    discovery = await client.discover();
  } catch {
    discovery = null;
  }
  return {
    endpoint: client.url,
    healthUrl,
    health,
    discovery,
    curatedGeneratorCount: Object.keys(CLI_CURATED_WASM_GENERATORS).length,
  };
}

/** Formats a crisp text or JSON hosted health & MCP capability readout. */
export function formatHostedHealthReport(report: HostedHealthReport, asJson = false): string {
  if (asJson) {
    return JSON.stringify(report, null, 2);
  }
  const lines: string[] = [
    'Arcward Hosted Health & MCP Capability Report',
    `Endpoint:   ${report.endpoint}`,
    `Health URL: ${report.healthUrl}`,
  ];
  if (report.health) {
    const h = report.health;
    lines.push(
      `Status:     ${h.status} (ok=${h.ok})${h.env ? ` · env=${h.env}` : ''}${h.isolation ? ` · isolation=${h.isolation}` : ''}`,
      `Build:      ${h.shortCommit ?? 'unknown'}${h.branch ? ` (${h.branch})` : ''}${h.builtAt ? ` · built ${h.builtAt}` : ''}`,
    );
    if (h.commitUrl) {
      lines.push(`Commit URL: ${h.commitUrl}`);
    }
  } else {
    lines.push('Status:     unavailable (GET /health did not return valid metadata)');
  }
  if (report.discovery) {
    const d = report.discovery;
    const wg = d.worldgen;
    const wgSummary = wg
      ? `${wg.registeredGeneratorsCount} generators (${wg.wasmAcceleratedCount} WASM, curated=${wg.curatedProfileCount})`
      : `${report.curatedGeneratorCount} curated WASM generators`;
    const serverName = safeStr(d.name, 64) ?? 'unknown';
    const serverVersion = safeStr(d.version, 32) ?? '0.0.0';
    const protoVer = safeStr(d.protocolVersion, 32) ?? 'unknown';
    const toolsCount = Array.isArray(d.tools) ? d.tools.length : 0;
    lines.push(
      `MCP Server: ${serverName} v${serverVersion} · protocol ${protoVer} · ${toolsCount} tools`,
      `Worldgen:   ${wgSummary}`,
    );
  }
  return lines.join('\n');
}
