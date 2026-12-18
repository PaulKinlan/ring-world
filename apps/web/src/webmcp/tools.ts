// W3C WebMCP tool implementations for `?flags=webmcp` (Lens 4 Phase 1B).
// Enforces rate limits, closed schemas, human pause/take-over sovereignty, and real sim physics.
import { defineCapability, toWebMcpTools } from '@arcward/capabilities';
import { webMcpCatalog } from './catalog.ts';
import {
  createWebMcpSessionHelpers,
  type WebMcpToolBindingEntry,
  type WebMcpToolBundle,
  type WebMcpToolsRuntime,
} from './tools/common.ts';
import { buildDiscoveryToolBindings } from './tools/discovery-tools.ts';
import { buildNavigationToolBindings } from './tools/navigation-tools.ts';
import { buildObserveToolBindings } from './tools/observe-tools.ts';
import type { WebMcpToolDefinition, WebMcpToolName, WebMcpToolResult } from './types.ts';

export type { WebMcpToolBundle, WebMcpToolsRuntime } from './tools/common.ts';

/**
 * Builds the rate-limited, human-sovereignty-gated WebMCP tools wired directly to `app`,
 * `@arcward/sim`'s `agent-api`, `@arcward/worldgen` generators/route-planner, `captureFrame`,
 * `probeShaderDebug`, and `followPath`.
 */
export function createWebMcpTools(rt: WebMcpToolsRuntime): WebMcpToolBundle {
  const session = createWebMcpSessionHelpers(rt);

  // Keep the sim-dependent schema bounds and session closures out of the connect panel.
  const bindings: Record<WebMcpToolName, WebMcpToolBindingEntry> = {
    ...buildObserveToolBindings(session),
    ...buildNavigationToolBindings(session),
    ...buildDiscoveryToolBindings(session),
  };

  const capabilities = webMcpCatalog.map(({ wireName, ...metadata }) => {
    const binding = bindings[wireName];
    return defineCapability<undefined, Promise<WebMcpToolResult> | WebMcpToolResult>({
      ...metadata,
      input: binding.inputSchema,
      run: binding.execute,
    });
  });
  const tools: WebMcpToolDefinition[] = toWebMcpTools(capabilities).map((tool, index) => {
    const entry = webMcpCatalog[index];
    const capability = capabilities[index];
    if (!entry || !capability || entry.wireName !== tool.name) {
      throw new Error(`Unexpected WebMCP alias: ${tool.name}`);
    }
    // The generic executor clamps input and throws on validation failure. The existing
    // browser contract checks pause/rate limits first and returns structured errors.
    return {
      ...tool,
      title: entry.title,
      annotations: entry.annotations,
      execute: capability.run,
    };
  });

  return {
    tools,
    abortActiveMove: session.abortActiveMove,
    dispose: session.dispose,
  };
}
