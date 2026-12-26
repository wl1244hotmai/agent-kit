import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from '../src/runtime/access.js';
import { policy } from '../src/runtime/policy.js';
import type { Adapters } from '../src/adapters/index.js';

const url = 'https://library.example';
const input = { url, action: 'read' };
const ok = (html = '<h1>Start</h1>', status = 200, location = '/') =>
  ({ status, headers: { 'content-type': 'text/html', location }, body: Buffer.from(html) });

test('a missing action uses generic access, a handler can plan a specific GET', async () => {
  const registry: Adapters = new Map([[url, {
    search: ({ query }) => ({ engine: 'http', url: '/find?q=' + encodeURIComponent(query!) }),
  }]]);
  const api = runtime(policy({}), registry, async u => ok('<p>' + u.pathname + '</p>'));
  const read = await api.access(input);
  assert.equal(read.strategy, 'generic');
  const result = await api.access({ url, action: 'search', query: 'A & B', fields: { path: 'p' } });
  assert.equal(result.strategy, 'adapter');
  assert.equal(result.url, url + '/find?q=A%20%26%20B');
  assert.deepEqual(result.fields.path, ['/find']);
});

test('closed grants, invalid fields and unavailable login cannot initiate requests', async () => {
  let calls = 0;
  const api = runtime(policy({ COOKIE_ORIGINS: url, COOKIE_CAPABILITIES: 'read,http' }),
    undefined, async () => { calls++; return ok(); });
  await assert.rejects(api.access({ ...input, fields: { title: 'h1' } }), /CAPABILITY_DENIED: extract/);
  assert.throws(() => api.login({ url }), /LOGIN_UNAVAILABLE/);
  await assert.rejects(api.access({ ...input, auth: 'authenticated' }), /LOGIN_UNAVAILABLE/);
  await assert.rejects(api.access({ ...input, action: 'next' }), /CAPABILITY_DENIED/);
  await assert.rejects(api.access({ ...input, url: url + ':8080' }), /DESTINATION_DENIED/);
  await assert.rejects(api.access({ ...input, url: 'https://other.example' }), /DESTINATION_DENIED/);
  await assert.rejects(api.access({ ...input, headers: { Cookie: 'secret' } }));
  await assert.rejects(api.access({ ...input, selector: '#invalid' }), /UNEXPECTED_SELECTOR/);
  assert.equal(calls, 0);
  assert.throws(() => policy({ COOKIE_CAPABILITIES: 'typo' }));
  assert.throws(() => policy({ COOKIE_ORIGINS: '' }).check(new URL(url)));
});

test('no generic retry on adapter error, denied engine, action or destination', async () => {
  let calls = 0;
  const api = (registry: Adapters) => runtime(policy({ COOKIE_CAPABILITIES: 'read,http' }),
    registry, async () => { calls++; return ok(); });
  await assert.rejects(api(new Map([[url, { read: { engine: 'browser' } }]])).access(input),
    /CAPABILITY_DENIED/);
  await assert.rejects(api(new Map([[url, { read: { engine: 'http', url: '//other.example' } }]])).access(input),
    /DESTINATION_DENIED/);
  await assert.rejects(api(new Map([[url, { read: () => { throw new Error('denied'); } }]])).access(input),
    /denied/);
  assert.equal(calls, 0);
});

test('each redirect must stay in scope and redirects have a budget', async () => {
  let calls = 0;
  const api = runtime(policy({}), undefined, async dest => {
    calls++;
    return ok('', 302, dest.pathname === '/' ? '/one' : 'https://else.example/');
  });
  await assert.rejects(api.access(input), /DESTINATION_DENIED/);
  assert.equal(calls, 2);
  const loop = runtime(policy({}), undefined, async () => ok('', 302));
  await assert.rejects(loop.access(input), /REDIRECT_LIMIT/);
});

test('a blocked response never triggers a browser retry', async () => {
  for (const code of [401, 403, 429]) {
    let calls = 0;
    const api = runtime(policy({}), undefined, async () => { calls++; return ok('<script></script>', code); });
    await assert.rejects(api.access(input), /SITE_DENIED/);
    assert.equal(calls, 1);
  }
});

test('the shipped site adapter does not impose a browser on other actions', async () => {
  const api = runtime(policy({ COOKIE_CAPABILITIES: 'read,http' }), undefined, async () => ok());
  const result = await api.access({ action: 'read', url: 'https://news.ycombinator.com/' });
  assert.equal(result.strategy, 'generic');
  assert.equal(result.engine, 'http');
});

test('explicit selectors cannot be ignored by an adapter, even for an HTTP plan', async () => {
  let calls = 0;
  const get = async () => { calls++; return ok(); };
  const hn = runtime(policy({}), undefined, get);
  await assert.rejects(hn.access({
    url: 'https://news.ycombinator.com/', action: 'next', selector: '#other',
  }), /SELECTOR_CONFLICT/);
  const api = runtime(policy({}), new Map([[url, { next: { engine: 'http', url: '/page2' } }]]), get);
  await assert.rejects(api.access({ url, action: 'next', selector: '#page' }), /SELECTOR_CONFLICT/);
  assert.equal(calls, 0);
});

test('invalid workflows fail before the first request', async () => {
  let calls = 0;
  for (const steps of [[], [{ op: 'search' }], [{ op: 'next' }, { op: 'next' }],
    [{ op: 'next' }, { op: 'wait' }]] as const) {
    const registry: Adapters = new Map([[url, { next: { engine: 'browser', steps: [...steps] } }]]);
    const api = runtime(policy({}), registry, async () => { calls++; return ok(); });
    await assert.rejects(api.access({ url, action: 'next' }), /ACTION_DENIED|MISSING_SELECTOR/);
  }
  assert.equal(calls, 0);
});
