// Structural parity, LOC bound, acyclic DAG, and zero performance.now() tests for mcp/tools.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { executeMcpTool, isMcpToolName, MCP_TOOLS, MCP_WRITE_TOOL_NAMES } from './tools.ts';

const here = dirname(fileURLToPath(import.meta.url));
const toolsDir = join(here, 'tools');

const EXPECTED_WRITE_TOOLS = ['submit_shared_edit', 'place_cairn', 'place_echo_stone'];

function collectSubmoduleFiles(): string[] {
  return readdirSync(toolsDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(toolsDir, f));
}

function localImports(filePath: string): string[] {
  const src = readFileSync(filePath, 'utf8');
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec) continue;
    const resolved = resolve(dirname(filePath), spec);
    if (resolved === resolve(here, 'tools.ts') || resolved.startsWith(`${toolsDir}/`)) {
      out.push(resolved);
    }
  }
  return out;
}

describe('mcp/tools modular barrel parity and structure', () => {
  it('preserves runtime exports, tool catalog entries, and write tool set', () => {
    expect(typeof executeMcpTool).toBe('function');
    expect(typeof isMcpToolName).toBe('function');
    expect(Array.isArray(MCP_TOOLS)).toBe(true);
    expect(MCP_TOOLS.length).toBe(20);
    for (const tool of MCP_TOOLS) {
      expect(isMcpToolName(tool.name)).toBe(true);
    }
    expect(isMcpToolName('nonexistent_tool')).toBe(false);
    expect([...MCP_WRITE_TOOL_NAMES].sort()).toEqual([...EXPECTED_WRITE_TOOLS].sort());
  });

  it('keeps tools.ts and all submodules <= 600 LOC with an acyclic DAG and zero performance.now()', () => {
    const files = [join(here, 'tools.ts'), ...collectSubmoduleFiles()];
    expect(files.length).toBeGreaterThanOrEqual(4);

    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src, `${file} must not call performance.now()`).not.toMatch(/\bperformance\.now\b/);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (file: string) => {
      if (visited.has(file)) return;
      expect(visiting.has(file), `cycle detected at ${file}`).toBe(false);
      visiting.add(file);
      for (const dep of localImports(file)) visit(dep);
      visiting.delete(file);
      visited.add(file);
    };
    for (const file of files) visit(file);
  });
});
