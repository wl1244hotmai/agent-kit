import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { Readable } from 'node:stream';
import { chromium } from 'playwright';
import { loginWindow } from '../src/engines/login.js';
import { runtime } from '../src/runtime/access.js';
import { sessions } from '../src/runtime/sessions.js';
import { policy } from '../src/runtime/policy.js';

const origin = 'https://books.example';
const url = origin + '/login';
const config = { COOKIE_LOGIN_URLS: url };
const read = { url: origin + '/account', action: 'read', auth: 'authenticated' };

test('login requires an exact allowed HTTPS URL and browser capability before launch', async () => {
  let launches = 0;
  const account = sessions(async () => { launches++; throw new Error('unexpected launch'); });
  const api = runtime(policy(config), undefined, undefined, account);
  for (const entry of ['http://books.example', 'https://user@books.example', url + '?x', url + '#x',
    'https://books.example:8080', url + ',' + origin + '/other']) {
    assert.throws(() => policy({ COOKIE_LOGIN_URLS: entry }));
  }
  for (const target of [url + '?next=account', url + '#login', origin + '/other']) {
    assert.throws(() => api.login({ url: target }), /LOGIN_URL_DENIED/);
  }
  assert.throws(() => api.login({ url: 'https://other.example/' }), /LOGIN_UNAVAILABLE/);
  assert.throws(() => api.login({ url, password: 'not-allowed' }));
  const restricted = runtime(policy({ ...config, COOKIE_CAPABILITIES: 'read,http' }), undefined, undefined, account);
  assert.throws(() => restricted.login({ url }), /CAPABILITY_DENIED/);
  const limited = runtime(policy({ ...config, COOKIE_ORIGINS: 'https://other.example' }), undefined, undefined, account);
  assert.throws(() => limited.login({ url }), /DESTINATION_DENIED/);
  await assert.rejects(api.access(read), /LOGIN_REQUIRED/);
  assert.equal(launches, 0);
});

test('isolated sign-in requires local approval, separates anonymous reads and cleans up', async t => {
  const browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.COOKIE_CHROMIUM_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block' });
  t.mock.method(browser, 'newContext', async () => context);
  context.on('page', page => {
    void page.route(url, route => route.fulfill({
      contentType: 'text/html',
      body: `<button onclick="document.cookie='demo=synthetic-test; Path=/; Secure'">Continue</button>`,
    }));
  });
  const account = sessions(target => loginWindow(target, browser));
  const api = runtime(policy(config), undefined, async () => ({
    status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from('<p>Public</p>'),
  }), account);
  t.after(() => api.close());
  assert.deepEqual(await api.login({ url }), { state: 'pending' });
  const [panel, tab] = context.pages();
  assert.ok(panel && tab);
  await tab.locator('button').click({ timeout: 2500 });
  await tab.close();
  await assert.rejects(api.access(read), /LOGIN_PENDING/);
  await panel.locator('button').click({ timeout: 2500 });
  await assert.doesNotReject(async () => {
    for (let i = 0; i < 100 && api.status({ url }).state === 'pending'; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(api.status({ url }).state, 'ready');
  });
  let echoed = false;
  let sent = false;
  t.mock.method(https, 'get', (_target: URL, options: https.RequestOptions, cb: (r: Readable) => void) => {
    sent = !!options.headers && 'cookie' in options.headers && options.headers.cookie === 'demo=synthetic-test';
    const response = Object.assign(Readable.from([Buffer.from(echoed ? 'synthetic-test' : '<p>Private</p>')]),
      { headers: { 'content-type': 'text/html' }, statusCode: 200, complete: true });
    queueMicrotask(() => cb(response));
    return new EventEmitter();
  });
  assert.equal((await api.access({ ...read, auth: 'anonymous' })).text, 'Public');
  assert.equal(sent, false);
  assert.equal((await api.access(read)).text, 'Private');
  assert.equal(sent, true);
  echoed = true;
  await assert.rejects(api.access(read), /SENSITIVE_RESPONSE/);
  assert.deepEqual(await api.logout({ url }), { state: 'none' });
  assert.equal(browser.isConnected(), false);
  await assert.rejects(api.access(read), /LOGIN_REQUIRED/);
});
