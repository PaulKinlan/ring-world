// Native MCP 2025-03-26 CLI helpers for `resources` and `prompts` subcommands:
//   - `resources --url <endpoint> [--read <uri>] [--json]`
//   - `prompts --url <endpoint> [--get <name>] [--ring <name>] [--bands <n>] [--ends rim|caps] [--goal <text>] [--json]`
// Zero third-party dependencies; runs natively on Node 22+.
import type {
  ArcwardMcpClient,
  McpPromptDescriptor,
  McpPromptResult,
  McpResourceContent,
  McpResourceDescriptor,
  McpResourceTemplateDescriptor,
  McpServerInfo,
} from './client.ts';

export interface ResourcesCatalogReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly resources: readonly McpResourceDescriptor[];
  readonly resourceTemplates: readonly McpResourceTemplateDescriptor[];
}

export interface ResourceReadReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly uri: string;
  readonly contents: readonly McpResourceContent[];
}

export interface PromptsCatalogReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly prompts: readonly McpPromptDescriptor[];
}

export interface FetchPromptGetOptions {
  readonly name: string;
  readonly ringKey?: string;
  readonly bands?: number;
  readonly ends?: 'rim' | 'caps';
  readonly goal?: string;
}

export interface PromptGetReport {
  readonly endpoint: string;
  readonly serverInfo: McpServerInfo;
  readonly name: string;
  readonly arguments: Readonly<Record<string, string>>;
  readonly prompt: McpPromptResult;
}

const PROMPTS_REQUIRING_RING_KEY = new Set(['explore-ringworld', 'survey-oneill-cylinder']);

/** Fetches static resources (`resources/list`) and URI templates (`resources/templates/list`). */
export async function fetchResourcesCatalog(
  client: ArcwardMcpClient,
): Promise<ResourcesCatalogReport> {
  const init = await client.initialize();
  const [resources, resourceTemplates] = await Promise.all([
    client.listResources(),
    client.listResourceTemplates(),
  ]);
  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    resources,
    resourceTemplates,
  };
}

/** Reads a specific MCP resource URI (`resources/read`). */
export async function fetchResourceRead(
  client: ArcwardMcpClient,
  uri: string,
): Promise<ResourceReadReport> {
  const trimmed = uri.trim();
  if (!trimmed) throw new RangeError('resources --read requires a non-empty URI');
  const init = await client.initialize();
  const contents = await client.readResource(trimmed);
  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    uri: trimmed,
    contents,
  };
}

/** Lists all registered MCP prompts (`prompts/list`). */
export async function fetchPromptsCatalog(client: ArcwardMcpClient): Promise<PromptsCatalogReport> {
  const init = await client.initialize();
  const prompts = await client.listPrompts();
  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    prompts,
  };
}

/** Builds clean string `arguments` for MCP `prompts/get`. */
export function buildPromptArguments(
  opts: Readonly<FetchPromptGetOptions>,
  defaultRingKey = 'amber-hollow',
): Record<string, string> {
  const args: Record<string, string> = {};
  const name = opts.name.trim();
  const ringKey = opts.ringKey?.trim();
  if (ringKey) {
    args.ringKey = ringKey;
  } else if (PROMPTS_REQUIRING_RING_KEY.has(name) && defaultRingKey.trim()) {
    args.ringKey = defaultRingKey.trim();
  }
  if (opts.bands !== undefined) {
    args.bands = String(opts.bands);
  }
  if (opts.ends) {
    args.ends = opts.ends;
  }
  const goal = opts.goal?.trim();
  if (goal) {
    args.goal = goal;
  }
  return args;
}

/** Fetches a rendered MCP prompt mission briefing (`prompts/get`). */
export async function fetchPromptGet(
  client: ArcwardMcpClient,
  opts: Readonly<FetchPromptGetOptions>,
  defaultRingKey = 'amber-hollow',
): Promise<PromptGetReport> {
  const name = opts.name.trim();
  if (!name) throw new RangeError('prompts --get requires a non-empty prompt name');
  const init = await client.initialize();
  const args = buildPromptArguments(opts, defaultRingKey);
  const prompt = await client.getPrompt(name, args);
  return {
    endpoint: client.url,
    serverInfo: init.serverInfo,
    name,
    arguments: args,
    prompt,
  };
}

export function formatResourcesCatalog(
  report: Readonly<ResourcesCatalogReport>,
  json = false,
): string {
  if (json) return JSON.stringify(report, null, 2);
  const lines: string[] = [];
  lines.push(`Arcward MCP Resources — ${report.endpoint}`);
  lines.push(`Server: ${report.serverInfo.name} v${report.serverInfo.version}`);
  lines.push('');
  lines.push(`Static Resources (${report.resources.length}):`);
  if (report.resources.length === 0) {
    lines.push('  (none)');
  } else {
    for (const r of report.resources) {
      lines.push(`  - ${r.uri} [${r.mimeType}] — ${r.name}`);
      if (r.description) lines.push(`      ${r.description}`);
    }
  }
  lines.push('');
  lines.push(`Resource Templates (${report.resourceTemplates.length}):`);
  if (report.resourceTemplates.length === 0) {
    lines.push('  (none)');
  } else {
    for (const t of report.resourceTemplates) {
      lines.push(`  - ${t.uriTemplate} [${t.mimeType}] — ${t.name}`);
      if (t.description) lines.push(`      ${t.description}`);
    }
  }
  lines.push('');
  lines.push('Tip: read any URI with `--read <uri>` (e.g. `--read arcward://guide/navigation`).');
  return lines.join('\n');
}

export function formatResourceRead(report: Readonly<ResourceReadReport>, json = false): string {
  if (json) return JSON.stringify(report, null, 2);
  const lines: string[] = [];
  lines.push(`Arcward MCP Resource — ${report.uri}`);
  lines.push(`Server: ${report.serverInfo.name} v${report.serverInfo.version}`);
  if (report.contents.length === 0) {
    lines.push('(no content returned)');
    return lines.join('\n');
  }
  for (const item of report.contents) {
    lines.push(`MIME: ${item.mimeType}`);
    lines.push('');
    if (item.mimeType === 'application/json') {
      try {
        lines.push(JSON.stringify(JSON.parse(item.text), null, 2));
      } catch {
        lines.push(item.text);
      }
    } else {
      lines.push(item.text.trimEnd());
    }
  }
  return lines.join('\n');
}

export function formatPromptsCatalog(report: Readonly<PromptsCatalogReport>, json = false): string {
  if (json) return JSON.stringify(report, null, 2);
  const lines: string[] = [];
  lines.push(`Arcward MCP Prompts — ${report.endpoint}`);
  lines.push(`Server: ${report.serverInfo.name} v${report.serverInfo.version}`);
  lines.push('');
  lines.push(`Prompts (${report.prompts.length}):`);
  if (report.prompts.length === 0) {
    lines.push('  (none)');
  } else {
    for (const p of report.prompts) {
      const argSig =
        Array.isArray(p.arguments) && p.arguments.length > 0
          ? p.arguments.map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(' ')
          : '';
      lines.push(`  - ${p.name}${argSig ? ` (${argSig})` : ''}`);
      if (p.description) lines.push(`      ${p.description}`);
      for (const a of p.arguments ?? []) {
        lines.push(`      · ${a.name} (${a.required ? 'required' : 'optional'}): ${a.description}`);
      }
    }
  }
  lines.push('');
  lines.push(
    'Tip: render any mission briefing with `--get <name>` (e.g. `--get explore-ringworld --ring amber-hollow`).',
  );
  return lines.join('\n');
}

export function formatPromptGet(report: Readonly<PromptGetReport>, json = false): string {
  if (json) return JSON.stringify(report, null, 2);
  const lines: string[] = [];
  lines.push(`Arcward MCP Prompt — ${report.name}`);
  lines.push(`Server: ${report.serverInfo.name} v${report.serverInfo.version}`);
  if (report.prompt.description) {
    lines.push(`Description: ${report.prompt.description}`);
  }
  const argEntries = Object.entries(report.arguments);
  if (argEntries.length > 0) {
    lines.push(`Arguments: ${argEntries.map(([k, v]) => `${k}=${v}`).join(', ')}`);
  }
  lines.push('');
  if (report.prompt.messages.length === 0) {
    lines.push('(no messages returned)');
  } else {
    for (const msg of report.prompt.messages) {
      lines.push(`[${msg.role}]`);
      lines.push(msg.content.text.trimEnd());
      lines.push('');
    }
  }
  return lines.join('\n').trimEnd();
}
