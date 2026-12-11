import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { reviewedCatalog, catalogRoot } from './catalog.mjs';
import { serve } from './http.mjs';

const catalog = reviewedCatalog();
const connections = new Map();
async function open(descriptor) {
  const client = new Client({ name: 'awesome-reviewed-mcp', version: '1.0' }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(catalogRoot, descriptor.id, 'server.mjs')],
    cwd: '/tmp',
    stderr: 'ignore',
    env: { HOME: '/tmp', PATH: '/usr/local/bin:/usr/bin:/bin' },
  });
  try {
    await client.connect(transport, { timeout: 4000 });
    const listed = [];
    let cursor;
    const cursors = new Set();
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 4000 });
      listed.push(...page.tools);
      if (listed.length > 128 || (page.nextCursor && cursors.has(page.nextCursor)))
        throw Error('too_large');
      cursor = page.nextCursor;
      cursors.add(cursor);
    } while (cursor);
    const tools = descriptor.tools.map((rule) => {
      const found = listed.filter((t) => t.name === rule.name);
      if (found.length !== 1) throw Error('catalog_changed');
      return found[0];
    });
    return { client, tools };
  } catch (e) {
    await client.close();
    throw e;
  }
}
async function connection(d) {
  let entry = connections.get(d.fingerprint);
  if (!entry) {
    entry = open(d);
    connections.set(d.fingerprint, entry);
    try {
      const { client } = await entry;
      client.onclose = () => {
        if (connections.get(d.fingerprint) === entry) connections.delete(d.fingerprint);
      };
    } catch (e) {
      if (connections.get(d.fingerprint) === entry) connections.delete(d.fingerprint);
      throw e;
    }
  }
  return entry;
}
await serve(
  '/run/awesome-owner-runner/runner.sock',
  async (op, { server, fingerprint, tool, arguments: args }) => {
    const d = catalog.get(server);
    if (!d || d.fingerprint !== fingerprint) throw Error('catalog_changed');
    if (op !== 'mcp_tools' && (op !== 'mcp_call' || !d.tools.some((t) => t.name === tool)))
      throw Error('invalid_request');
    const { client, tools } = await connection(d);
    if (op === 'mcp_tools') return tools;
    return client.callTool({ name: tool, arguments: args }, undefined, { timeout: 6000 });
  },
  0o660,
);
