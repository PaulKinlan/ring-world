// ?flags=mcp-connect: "Invite an AI Agent" MCP & WebMCP Connect Modal (Alt+Shift+N).
// Cold-boot-diet safe: zero eager heavy-package value imports; lazy dynamic `import()`.
import { obs } from '@arcward/obs';
import type { McpConnectHandle } from '../mcp-connect/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const MCP_CONNECT_FLAG = 'mcp-connect';

const flag: FeatureFlag = {
  name: MCP_CONNECT_FLAG,
  task: 'mcp-connect',
  hub: {
    label: 'Mcp Connect',
    milestone: 'other',
    description:
      'MCP Connect v5: WebMCP v7 (18 tools) & Remote MCP v8 (18 tools / 6 resources) directories, habitat-aware CLI snippets & 1-click Copy (Alt+Shift+N).',
  },
  turnsOn:
    'Invite an AI Agent modal (Alt+Shift+N) with copyable MCP config, Explorer prompt, WebMCP status & guardrails',
  apply(app) {
    let stopped = false;
    let handle: McpConnectHandle | undefined;

    void import('../mcp-connect/boot.ts')
      .then(({ attachMcpConnect }) => {
        if (stopped) return;
        handle = attachMcpConnect(app);
      })
      .catch((err: unknown) => {
        if (!stopped) {
          obs.error(err, { source: 'mcp-connect-flag' });
        }
      });

    return () => {
      stopped = true;
      handle?.stop();
      handle = undefined;
    };
  },
};

export default flag;
