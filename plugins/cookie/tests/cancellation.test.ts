import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../src/server.js';
import { runtime } from '../src/runtime/access.js';
import { policy } from '../src/runtime/policy.js';
import { sessions, type LoginWindow } from '../src/runtime/sessions.js';

const origin = 'https://books.example';
const config = policy({ COOKIE_LOGIN_URLS: origin + '/login' });

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

async function connect(api: ReturnType<typeof runtime>) {
  const [left, right] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'cancellation-test', version: '1' });
  await createServer(api).connect(right);
  await client.connect(left);
  return client;
}

test('MCP cancellation stops a late redirect and preserves concurrent authenticated access',
  { timeout: 5000 }, async t => {
    const started = gate();
    const release = gate();
    const secondStarted = gate();
    const requests: string[] = [];
    let active!: AbortSignal;
    const account = sessions(async () => ({
      ready: Promise.resolve(), closed: new Promise<void>(() => {}), async close() {},
      async get(url, signal): ReturnType<LoginWindow['get']> {
        requests.push(url.pathname);
        if (url.pathname === '/first') {
          active = signal;
          started.release();
          // Simulate a transport whose response arrives after cancellation.
          await release.wait;
          return { status: 302, body: Buffer.alloc(0), headers: { location: '/second' } };
        }
        if (url.pathname === '/other') {
          secondStarted.release();
          await release.wait;
          signal.throwIfAborted();
        }
        return { status: 200, body: Buffer.from('Member'), headers: { 'content-type': 'text/plain' } };
      },
    }));
    const api = runtime(config, undefined, async () => assert.fail('anonymous fallback'), account);
    const client = await connect(api);
    t.after(async () => { release.release(); await client.close(); });
    await api.login({ url: origin + '/login' });
    const read = (path: string, signal?: AbortSignal) => client.callTool({
      name: 'cookie_access', arguments: { action: 'read', url: origin + path, auth: 'authenticated' },
    }, undefined, { signal });
    const caller = new AbortController();
    const first = read('/first', caller.signal);
    await started.wait;
    const other = read('/other');
    await secondStarted.wait;
    caller.abort('private cancellation reason');
    await assert.rejects(first);
    await client.ping();
    const interrupted = active.aborted;
    release.release();
    await setImmediate();
    assert.deepEqual(requests, ['/first', '/other']);
    assert.equal(interrupted, true);
    assert.equal(active.reason.message, 'REQUEST_CANCELLED');
    assert.match(JSON.stringify((await other).content), /Member/);
    assert.equal(api.status({ url: origin }).state, 'ready');
    assert.match(JSON.stringify((await read('/later')).content), /Member/);
  });

test('a pre-cancelled call cannot select an adapter or begin a request', async () => {
  const api = runtime(config, new Map([[origin, {
    read: () => assert.fail('unexpected adapter'),
  }]]), async () => assert.fail('unexpected request'));
  await assert.rejects(api.access({ url: origin, action: 'read' }, AbortSignal.abort('private')),
    { message: 'REQUEST_CANCELLED' });
});

test('cancelling cookie_login over MCP releases only the launch it started',
  { timeout: 5000 }, async t => {
    const started = gate();
    const release = gate();
    const closed = gate();
    let launch!: AbortSignal;
    const api = runtime(config, undefined, undefined, sessions(async (_, signal) => {
      launch = signal;
      started.release();
      await release.wait;
      return {
        ready: new Promise<void>(() => {}), closed: closed.wait,
        get: async () => assert.fail('unexpected request'),
        async close() { closed.release(); },
      };
    }));
    const client = await connect(api);
    t.after(async () => { release.release(); await client.close(); });
    const caller = new AbortController();
    const args = { url: origin + '/login' };
    const login = client.callTool({ name: 'cookie_login', arguments: args }, undefined, { signal: caller.signal });
    await started.wait;
    caller.abort();
    await assert.rejects(login);
    await client.ping();
    assert.equal(launch.aborted, true);
    assert.equal(api.status(args).state, 'none');
    release.release();
    await closed.wait;
  });
