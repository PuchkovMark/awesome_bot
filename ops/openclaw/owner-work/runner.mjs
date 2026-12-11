import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { reviewedCatalog, catalogRoot } from './catalog.mjs';
import { serve } from './http.mjs';
const catalog = reviewedCatalog();
await serve(
  '/run/awesome-owner-runner/runner.sock',
  async (op, { server, fingerprint, tool, arguments: args }) => {
    const d = catalog.get(server);
    if (!d || d.fingerprint !== fingerprint) throw Error('catalog_changed');
    if (op !== 'mcp_tools' && (op !== 'mcp_call' || !d.tools.some((t) => t.name === tool)))
      throw Error('invalid_request');
    const client = new Client(
      { name: 'awesome-reviewed-mcp', version: '1.0' },
      { capabilities: {} },
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(catalogRoot, server, 'server.mjs')],
      cwd: '/tmp',
      stderr: 'ignore',
      env: { HOME: '/tmp', PATH: '/usr/local/bin:/usr/bin:/bin' },
    });
    try {
      await client.connect(transport, { timeout: 4000 });
      const listed = [];
      let cursor;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 4000 });
        listed.push(...page.tools);
        if (listed.length > 128) throw Error('too_large');
        cursor = page.nextCursor;
      } while (cursor);
      const tools = listed.filter((t) => d.tools.some((r) => r.name === t.name));
      if (tools.length !== d.tools.length) throw Error('catalog_changed');
      if (op === 'mcp_tools') return tools;
      return await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 6000 });
    } finally {
      await client.close();
    }
  },
  0o660,
);
