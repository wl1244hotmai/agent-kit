import assert from 'node:assert/strict';
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { addAbortSignal, PassThrough, Readable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { fetchOnce, isPublicAddress } from '../src/engines/http.js';
import { network } from '../src/runtime/network.js';
import { AccessError, policy } from '../src/runtime/policy.js';

const url = new URL('http://site.invalid/path?secret=hidden');
const signal = new AbortController().signal;

test('only public unicast addresses can become socket destinations', () => {
  for (const ip of [
    'garbage', '0.0.0.0', '127.0.0.1', '10.1.1.1', '100.64.0.1', '169.254.169.254',
    '172.16.0.1', '192.168.0.1', '192.0.2.1', '192.88.99.1', '198.18.0.1', '224.0.0.1',
    '240.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', '::10.0.0.1',
    '64:ff9b::7f00:1', '100::1', 'fc00::1', 'fe80::1%en0', 'ff02::1', '2001:db8::1',
    '2001::123', '2002:7f00:1::1', '3fff::1',
  ]) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ['93.184.216.34', '2606:4700:4700::1111']) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
});

test('URL credentials, local names and normalized private literals never reach a socket', async (t) => {
  const get = t.mock.method(http, 'get', () => assert.fail('unexpected request'));
  for (const target of [
    'file:///tmp/test', 'http://user:pass@site.invalid', 'http://localhost.', 'http://a.local',
    'http://127.1', 'http://2130706433', 'http://0x7f000001', 'http://[::ffff:7f00:1]',
  ]) await assert.rejects(fetchOnce(new URL(target), signal), /DESTINATION_DENIED/);
  await assert.rejects(fetchOnce(url, AbortSignal.abort('hidden')), /aborted/);
  assert.equal(get.mock.callCount(), 0);
});

// Exercise the real request options and streaming logic without opening a socket.
function fakeGet(t: TestContext, headers: http.IncomingHttpHeaders, chunks: Buffer[]) {
  return t.mock.method(http, 'get', (_url: URL, _opts: http.RequestOptions, cb: (res: Readable) => void) => {
    const req = new EventEmitter();
    const res = Object.assign(Readable.from(chunks), { headers, complete: true, statusCode: 302 });
    queueMicrotask(() => cb(res));
    return req;
  });
}

test('GET is anonymous, single-hop, and exposes only allowed headers', async (t) => {
  const headers = {
    'content-type': 'text/html',
    'location': 'http://127.0.0.1',
    'content-security-policy': "default-src 'self'",
  };
  const get = fakeGet(t, { ...headers, 'set-cookie': ['token=hidden'], 'x-private': 'hidden' },
    [Buffer.from('a'), Buffer.from('b')]);
  const result = await fetchOnce(url, signal);
  assert.deepEqual(result, { status: 302, headers, body: Buffer.from('ab') });
  assert.equal(get.mock.callCount(), 1);
  const options = get.mock.calls[0]!.arguments[1] as http.RequestOptions;
  assert.deepEqual(options.headers, { 'accept-encoding': 'identity' });
  assert.equal(options.agent, false);
  assert.equal(options.signal, signal);

  const addresses = [{ family: 4, address: '93.184.216.34' }];
  t.mock.method(dns, 'lookup', (
    _host: string, _opts: unknown, cb: (error: null, answers: dns.LookupAddress[]) => void,
  ) => cb(null, addresses));
  const lookup = options.lookup!;
  lookup(url.hostname, { all: true }, (err, result) => {
    assert.ifError(err);
    assert.deepEqual(result, addresses);
  });
  addresses.push({ family: 4, address: '127.0.0.1' });
  lookup(url.hostname, { all: true }, (err) => assert.ok(err, 'mixed DNS answers must fail closed'));
});

test('non-identity and oversized streams fail closed', async (t) => {
  const compressed = fakeGet(t, { 'content-encoding': 'gzip' }, []);
  await assert.rejects(fetchOnce(url, signal), /encoding/);
  compressed.mock.restore();
  fakeGet(t, {}, [Buffer.alloc(2 * 1024 * 1024), Buffer.from('x')]);
  await assert.rejects(fetchOnce(url, signal), /exceeds/);
});

test('transport errors do not disclose URLs or tokens', async (t) => {
  t.mock.method(http, 'get', () => {
    const req = new EventEmitter();
    queueMicrotask(() => req.emit('error', new Error(url.href)));
    return req;
  });
  await assert.rejects(fetchOnce(url, signal), { message: 'HTTP request failed' });
});

test('the shared byte limit aborts concurrent streams before any response completes', async (t) => {
  const streams: PassThrough[] = [];
  t.mock.method(http, 'get', (_url: URL, opts: http.RequestOptions, cb: (res: Readable) => void) => {
    const res = Object.assign(new PassThrough(), { headers: {}, statusCode: 200 });
    streams.push(res);
    cb(addAbortSignal(opts.signal!, res));
    return new EventEmitter();
  });
  const net = network(url.origin, policy({}));
  const pending = Array.from({ length: 5 }, () => assert.rejects(net.request(url),
    (error: unknown) => error instanceof AccessError && error.message === 'BYTE_LIMIT'));
  const mib = Buffer.alloc(1024 * 1024);
  for (const stream of streams) stream.write(mib);
  for (const stream of streams.slice(0, 3)) stream.write(mib);
  assert.equal(net.signal.aborted, false);
  streams[4]!.write(Buffer.from('x'));
  assert.equal(net.signal.aborted, true);
  assert.ok(streams.every(stream => stream.destroyed));
  await Promise.all(pending);
});

test('buffered and streamed transports share one budget without double charging', async () => {
  const body = Buffer.alloc(2 * 1024 * 1024);
  let calls = 0;
  const net = network(url.origin, policy({}), async (_url, _signal, charge) => {
    if (++calls % 2 === 0) charge?.(body.length);
    return { body, status: 200, headers: {} };
  });
  for (let i = 0; i < 4; i++) await net.request(url);
  await assert.rejects(net.request(url), /BYTE_LIMIT/);
  await assert.rejects(net.request(url), /BYTE_LIMIT/);
  assert.equal(calls, 5);
});

test('closing or denying an operation cancels pending work and prevents new requests', async () => {
  for (const reason of ['close', 'destination', 'site']) {
    let calls = 0;
    const net = network(url.origin, policy({}), async (_url, signal) => {
      if (++calls === 1) {
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        throw new Error('socket closed');
      }
      return { body: Buffer.alloc(0), status: 403, headers: {} };
    });
    const pending = net.request(url);
    if (reason === 'close') {
      net.close();
      net.close();
    } else if (reason === 'destination') {
      assert.throws(() => net.check(new URL('https://else.invalid/')), /DESTINATION_DENIED/);
    } else {
      await assert.rejects(net.request(url), /SITE_DENIED: 403/);
    }
    assert.ok(net.signal.aborted);
    for (const request of [pending, net.request(url)]) {
      await assert.rejects(request, (error: unknown) => error === net.signal.reason);
    }
    assert.equal(calls, reason === 'site' ? 2 : 1);
  }
});
