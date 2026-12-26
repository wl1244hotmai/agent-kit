import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { AccessError } from '../src/runtime/policy.js';
import { sessions, type LoginWindow } from '../src/runtime/sessions.js';

const url = new URL('https://site.invalid/login');
const other = new URL('https://other.invalid/');
const page = new URL('/profile', url);
const signal = new AbortController().signal;
const ok = { status: 200, headers: {}, body: Buffer.from('ok') };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function fakeWindow(get: LoginWindow['get'] = async () => ok) {
  const ready = deferred<void>();
  const closed = deferred<void>();
  let closes = 0;
  const window: LoginWindow = {
    ready: ready.promise, closed: closed.promise, get,
    async close() { closes++; },
  };
  return { window, ready, closed, closes: () => closes };
}

test('one pending window per origin, usable only after manual readiness', async () => {
  let calls = 0;
  const tab = fakeWindow(async (target, _signal, charge) => {
    assert.equal(target.href, page.href);
    charge?.(ok.body.length);
    return ok;
  });
  const api = sessions(async () => { calls++; return tab.window; });
  assert.throws(() => api.transport(url), /LOGIN_REQUIRED/);
  assert.deepEqual(await Promise.all([api.login(url), api.login(page)]),
    [{ state: 'pending' }, { state: 'pending' }]);
  assert.throws(() => api.transport(page), /LOGIN_PENDING/);
  tab.ready.resolve();
  await tab.window.ready;
  assert.deepEqual(api.status(page), { state: 'ready' });
  assert.deepEqual(await api.login(page), { state: 'ready' });
  assert.equal(calls, 1);
  const get = api.transport(url);
  let bytes = 0;
  assert.deepEqual(await get(page, signal, n => { bytes += n; }), ok);
  assert.equal(bytes, ok.body.length);
  for (const dest of [other, new URL('http://site.invalid'), new URL('https://site.invalid:9443')]) {
    assert.deepEqual(api.status(dest), { state: 'none' });
    assert.throws(() => api.transport(dest), /LOGIN_REQUIRED/);
    await assert.rejects(get(dest, signal), /DESTINATION_DENIED/);
  }
  await assert.rejects(get(new URL('https://user:pw@site.invalid/'), signal), /DESTINATION_DENIED/);
  await assert.rejects(get(new URL('blob:https://site.invalid/id'), signal), /DESTINATION_DENIED/);
  tab.closed.resolve();
  await tab.window.closed;
  assert.deepEqual(api.status(url), { state: 'none' });
  await assert.rejects(get(page, signal), /SESSION_CLOSED/);
  await api.close();
  assert.equal(tab.closes(), 1);
});

test('logout invalidates a slow opener and its later events cannot supersede a new session', async () => {
  const opening = deferred<LoginWindow>();
  const first = fakeWindow();
  const second = fakeWindow();
  let calls = 0;
  const api = sessions(async () => ++calls === 1 ? opening.promise : second.window);
  const pending = api.login(url);
  assert.deepEqual(await api.logout(url), { state: 'none' });
  await assert.rejects(pending, /SESSION_CLOSED/);
  await api.login(url);
  opening.resolve(first.window);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(first.closes(), 1);
  first.ready.resolve();
  first.closed.resolve();
  await first.window.closed;
  assert.deepEqual(api.status(url), { state: 'pending' });
  assert.equal(second.closes(), 0);
  await api.close();
  assert.equal(second.closes(), 1);
});

test('a pre-cancelled login never opens a window or exposes the cancellation reason', async () => {
  const api = sessions(async () => assert.fail('unexpected login launch'));
  const cancelled = AbortSignal.abort(new AccessError('sensitive reason'));
  await assert.rejects(api.login(url, cancelled), { message: 'REQUEST_CANCELLED' });
  assert.equal(api.status(url).state, 'none');
  await api.close();
});

test('cancelling launch aborts only its own opener and disposes any late window', async () => {
  const opening = deferred<LoginWindow>();
  const cancelled = fakeWindow();
  const replacement = fakeWindow();
  const controller = new AbortController();
  const launches: AbortSignal[] = [];
  const api = sessions((_url, signal) => {
    launches.push(signal);
    return launches.length === 1 ? opening.promise : Promise.resolve(replacement.window);
  });
  const pending = api.login(url, controller.signal);
  controller.abort('sensitive reason');
  assert.equal(launches[0]?.aborted, true);
  assert.equal(api.status(url).state, 'none');
  await assert.rejects(pending, { message: 'REQUEST_CANCELLED' });
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  await api.login(url);
  opening.resolve(cancelled.window);
  await opening.promise;
  assert.equal(cancelled.closes(), 1);
  cancelled.ready.resolve();
  cancelled.closed.resolve();
  await cancelled.window.closed;
  assert.equal(api.status(url).state, 'pending');
  assert.equal(launches[1]?.aborted, false);
  assert.equal(replacement.closes(), 0);
  await api.close();
});

test('duplicate and completed login calls cannot cancel a pending or ready session', async () => {
  const opening = deferred<LoginWindow>();
  const tab = fakeWindow();
  const api = sessions(() => opening.promise);
  const creator = new AbortController();
  const pending = api.login(url, creator.signal);
  const duplicate = new AbortController();
  const joined = api.login(url, duplicate.signal);
  duplicate.abort();
  assert.deepEqual(await joined, { state: 'pending' });
  opening.resolve(tab.window);
  assert.deepEqual(await pending, { state: 'pending' });
  assert.equal(getEventListeners(creator.signal, 'abort').length, 0);
  creator.abort();
  assert.equal(api.status(url).state, 'pending');
  tab.ready.resolve();
  await tab.window.ready;
  const reuse = new AbortController();
  assert.deepEqual(await api.login(url, reuse.signal), { state: 'ready' });
  reuse.abort();
  assert.deepEqual(await api.transport(url)(page, signal), ok);
  assert.equal(tab.closes(), 0);
  await api.close();
});

test('pending expiry includes slow launch and does not leave a late window open', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const opening = deferred<LoginWindow>();
  const tab = fakeWindow();
  const api = sessions(() => opening.promise, 50);
  const pending = api.login(url);
  t.mock.timers.tick(50);
  await assert.rejects(pending, /SESSION_CLOSED/);
  assert.equal(api.status(url).state, 'none');
  opening.resolve(tab.window);
  await opening.promise;
  assert.equal(tab.closes(), 1);
  await api.close();
});

test('readiness starts a fixed TTL and expiry or logout aborts in-flight work', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  for (const action of ['expire', 'logout']) {
    const response = deferred<typeof ok>();
    const active: AbortSignal[] = [];
    const tab = fakeWindow(async (_dest, scoped) => {
      active.push(scoped);
      return response.promise;
    });
    const api = sessions(async () => tab.window, 50, 100);
    await api.login(url);
    t.mock.timers.tick(49);
    tab.ready.resolve();
    await tab.window.ready;
    t.mock.timers.tick(99);
    assert.equal((await api.login(page)).state, 'ready');
    const get = api.transport(url);
    const pending = get(page, signal);
    if (action === 'expire') t.mock.timers.tick(1);
    else await api.logout(url);
    assert.ok(active[0]?.aborted);
    await assert.rejects(pending, /SESSION_CLOSED/);
    response.resolve(ok);
    await assert.rejects(get(page, signal), /SESSION_CLOSED/);
    assert.equal(api.status(page).state, 'none');
    await api.close();
    assert.equal(tab.closes(), 1);
  }
});

test('opener, readiness, transport and abort failures do not expose their details', async () => {
  const secret = new Error('https://site.invalid/?secret=private');
  const first = fakeWindow();
  const second = fakeWindow(async () => { throw secret; });
  let calls = 0;
  const api = sessions(async () => {
    if (++calls === 1) throw secret;
    return calls === 2 ? first.window : second.window;
  });
  await assert.rejects(api.login(url), { message: 'LOGIN_UNAVAILABLE' });
  await api.login(url);
  first.ready.reject(secret);
  await Promise.resolve();
  assert.equal(api.status(url).state, 'none');
  second.ready.resolve();
  assert.equal((await api.login(url)).state, 'ready');
  const get = api.transport(url);
  await assert.rejects(get(page, signal), { message: 'AUTHENTICATED_REQUEST_FAILED' });
  await assert.rejects(get(page, AbortSignal.abort(secret)), { message: 'REQUEST_ABORTED' });
  const limit = new AccessError('BYTE_LIMIT');
  await assert.rejects(get(page, AbortSignal.abort(limit)), e => e === limit);
  await api.close();
});

test('shutdown closes every origin and prevents future logins', async () => {
  const a = fakeWindow();
  const b = fakeWindow();
  const api = sessions(async u => u.origin === url.origin ? a.window : b.window);
  await Promise.all([api.login(url), api.login(other)]);
  await api.close();
  await api.close();
  assert.deepEqual([a.closes(), b.closes()], [1, 1]);
  assert.equal(api.status(other).state, 'none');
  await assert.rejects(api.login(other), /SESSION_CLOSED/);
});
