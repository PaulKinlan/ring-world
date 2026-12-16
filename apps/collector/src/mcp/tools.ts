// Worker-local handlers for the remote MCP tools. Only the request context holds identity and bindings.
import type { Env } from '../env.ts';
import { checkDualRateLimit, tokenBucketQuota } from '../lib/rate-limit.ts';
import { createRemoteRegistry } from './tool-catalog.ts';
import { catalogToolHandlers } from './tools/catalog-tools.ts';
import {
  asObj,
  defaultReadIpLimiter,
  defaultReadLimiter,
  defaultWriteIpLimiter,
  defaultWriteLimiter,
  type Handler,
  type McpExecutionOptions,
  type McpToolExecutionError,
  type McpToolExecutionOutcome,
} from './tools/common.ts';
import { sessionToolHandlers } from './tools/session-tools.ts';
import { worldWriteToolHandlers } from './tools/world-write-tools.ts';
import type { McpAgentIdentity, McpToolName } from './types.ts';

export type { McpExecutionOptions, McpToolExecutionError, McpToolExecutionOutcome };

const handlers: Record<McpToolName, Handler> = {
  ...catalogToolHandlers,
  ...worldWriteToolHandlers,
  ...sessionToolHandlers,
};

const registry = createRemoteRegistry(handlers);
export const MCP_TOOLS = registry.tools;
export const isMcpToolName = registry.isMcpToolName;
export const MCP_WRITE_TOOL_NAMES: ReadonlySet<string> = registry.writeNames;

/** Executes one validated MCP tool call under `identity`'s scoped rate limits. */
export async function executeMcpTool(
  toolName: McpToolName,
  rawArgs: unknown,
  identity: McpAgentIdentity,
  env: Env,
  opts: McpExecutionOptions = {},
): Promise<McpToolExecutionOutcome> {
  const args = asObj(rawArgs);
  if (!args) {
    return {
      ok: false,
      error: { kind: 'invalid_params', message: 'arguments must be a JSON object' },
    };
  }

  const now = opts.now ?? (() => Date.now());
  const nowMs = now();
  const capability = registry.resolve(toolName);
  const isWrite = capability.effect === 'world-edit';
  const limiter = isWrite
    ? (opts.writeLimiter ?? defaultWriteLimiter)
    : (opts.readLimiter ?? defaultReadLimiter);
  const ipKey = opts.clientIpKey ?? 'ip:anonymous';
  const ipLim = opts.skipHandlerIpLimit
    ? null
    : isWrite
      ? (opts.writeIpLimiter ?? (env.ENV === 'dev' ? null : defaultWriteIpLimiter))
      : (opts.readIpLimiter ?? (env.ENV === 'dev' ? null : defaultReadIpLimiter));
  const rl = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(limiter, `${identity.authorId}:${isWrite ? 'w' : 'r'}`, nowMs),
    ...(ipLim
      ? { ipMemory: tokenBucketQuota(ipLim, `${ipKey}:mcp-${isWrite ? 'w' : 'r'}`, nowMs) }
      : {}),
    identityBinding: {
      binding: isWrite ? env.RL_WORLD_WRITE_ID : env.RL_MCP_READ_ID,
      key: `mcp-${isWrite ? 'w' : 'r'}:id:${identity.authorId}`,
    },
    ...(opts.skipHandlerIpLimit
      ? {}
      : {
          ipBinding: {
            binding: isWrite ? env.RL_WORLD_WRITE_IP : env.RL_MCP_READ_IP,
            key: `mcp-${isWrite ? 'w' : 'r'}:ip:${ipKey}`,
          },
        }),
  });
  if (!rl.allowed) {
    return {
      ok: false,
      error: {
        kind: 'rate_limited',
        message:
          rl.scope === 'ip'
            ? `${isWrite ? 'write' : 'read'} rate limit exceeded for this address`
            : `rate limit exceeded for ${identity.authorId}`,
      },
    };
  }

  return capability.run(args, { identity, env, opts, now, nowMs });
}
