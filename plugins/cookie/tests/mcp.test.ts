import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

test('the packaged stdio server exposes session tools and fails closed without credentials', async () => {
  const config = JSON.parse(readFileSync('mcp.json', 'utf8')).mcpServers.cookie;
  const client = new Client({ name: 'smoke', version: '1' });
  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args.map((arg: string) => arg.replace('${PLUGIN_ROOT}', process.cwd())),
    env: { COOKIE_CAPABILITIES: 'read,http', PATH: process.env.PATH! },
  });
  await client.connect(transport);
  try {
    assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), ['cookie_access', 'cookie_login', 'cookie_logout', 'cookie_status']);
    const url = 'https://example.com/';
    for (const [name, args, error] of [
      ['cookie_status', { url }, 'LOGIN_UNAVAILABLE'],
      ['cookie_logout', { url }, 'LOGIN_UNAVAILABLE'],
      ['cookie_login', { url }, 'LOGIN_UNAVAILABLE'],
      ['cookie_access', { url: 'http://127.0.0.1/', action: 'read' }, 'DESTINATION_DENIED'],
      ['cookie_access', { url, action: 'read', auth: 'authenticated' }, 'LOGIN_UNAVAILABLE'],
      ['cookie_access', { url, action: 'next' }, 'CAPABILITY_DENIED: next'],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, true);
      assert.deepEqual(result.content, [{ type: 'text', text: error }]);
    }
  } finally {
    await client.close();
  }
});
