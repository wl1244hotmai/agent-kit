import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from '../src/runtime/access.js';
import { AccessError, policy } from '../src/runtime/policy.js';

const url = 'https://books.example/';
function html(markup: string) {
  return { body: Buffer.from(markup), status: 200, headers: { 'content-type': 'text/html' } };
}

test('headless search and pagination use the same controlled transport', async () => {
  const seen: string[] = [];
  const api = runtime(policy({}), undefined, async dest => {
    seen.push(dest.href);
    switch (dest.pathname) {
      case '/': return html('<form action="/results"><input type="search" name="q"></form>');
      case '/results': return html('<h1>First</h1><a rel="next" href="/more">Next</a>');
      default: return html('<h1>Second</h1>');
    }
  });
  const first = await api.access({ action: 'search', query: 'agent kit', url, fields: { name: 'h1' } });
  assert.equal(first.url, url + 'results?q=agent+kit');
  assert.deepEqual(first.fields.name, ['First']);
  const second = await api.access({ url: first.url, action: 'next' });
  assert.equal(second.text, 'Second');
  assert.deepEqual(seen, [url, first.url, first.url, url + 'more']);
});

test('a browser adapter can use a declarative workflow to wait for dynamic updates', async () => {
  const api = runtime(policy({}), new Map([['https://books.example', { next: { engine: 'browser',
    steps: [{ op: 'next', selector: '#go' }, { op: 'wait', selector: 'h1' }] } }]]),
    async () => html(`<button id="go" onclick="document.body.innerHTML='<h1>Done</h1>'">More</button>`));
  const result = await api.access({ url, action: 'next' });
  assert.equal(result.strategy, 'adapter');
  assert.equal(result.text, 'Done');
});

test('cancelling an active browser workflow interrupts the request before the next click', async () => {
  const caller = new AbortController();
  const seen: string[] = [];
  let interrupted = false;
  const api = runtime(policy({}), new Map([['https://books.example', { next: { engine: 'browser',
    steps: [{ op: 'wait', selector: '#go' }, { op: 'next', selector: '#go' }] } }]]),
    async (dest, signal) => {
      seen.push(dest.pathname);
      if (dest.pathname === '/') return html('<a id="go" href="/more">Next</a><script src="/init.js"></script>');
      if (dest.pathname === '/init.js') {
        // Cancel during a render-blocking request. Its late response must not resume the workflow.
        caller.abort('private cancellation reason');
        interrupted = signal.aborted;
        return { status: 200, headers: { 'content-type': 'text/javascript' }, body: Buffer.alloc(0) };
      }
      return html('<h1>More</h1>');
    });
  await assert.rejects(api.access({ url, action: 'next' }, caller.signal),
    (error: unknown) => error instanceof AccessError && error.message === 'REQUEST_CANCELLED');
  assert.equal(interrupted, true);
  assert.deepEqual(seen, ['/', '/init.js']);
});

test('render empty script shells only with browser capability', async () => {
  const get = async () => html('<body><script>document.body.innerText = "Rendered"</script></body>');
  const api = runtime(policy({}), undefined, get);
  assert.equal((await api.access({ url, action: 'read' })).text, 'Rendered');
  await assert.rejects(runtime(policy({ COOKIE_CAPABILITIES: 'read,http' }), undefined, get)
    .access({ url, action: 'read' }), /CAPABILITY_DENIED/);
});

test('POST and off-origin navigations stop before the second request', async () => {
  for (const [markup, expected] of [
    ['<form method="post"><input name="q"></form>', /METHOD_DENIED/],
    ['<form action="https://other.example/"><input name="q"></form>', /DESTINATION_DENIED/],
  ] as const) {
    let calls = 0;
    const api = runtime(policy({}), undefined, async () => { calls++; return html(markup); });
    await assert.rejects(api.access({ url, action: 'search', query: 'one' }), expected);
    assert.equal(calls, 1);
  }
});

test('a missing explicit selector never triggers a different pagination control', async () => {
  let calls = 0;
  const api = runtime(policy({}), undefined, async () => {
    calls++;
    return html('<a href="/more">Next</a>');
  });
  await assert.rejects(api.access({ url, action: 'next', selector: '#missing' }), /CONTROL_NOT_FOUND/);
  assert.equal(calls, 1);
});

test('a browser redirect cannot send Chromium beyond the authorized origin', async () => {
  let calls = 0;
  const api = runtime(policy({}), undefined, async () => {
    calls++;
    return { status: 302, headers: { location: 'https://other.example' }, body: Buffer.alloc(0) };
  });
  await assert.rejects(api.access({ url, action: 'next' }), /BROWSER_REDIRECT_DENIED/);
  assert.equal(calls, 1);
});

test('a late denial of a pending request prevents a successful page result', async () => {
  const api = runtime(policy({}), new Map([['https://books.example', { read: { engine: 'browser' } }]]),
    async dest => {
      if (dest.pathname === '/') return html('<p>Visible</p><script>fetch("/data")</script>');
      await new Promise(resolve => setTimeout(resolve, 250));
      return { ...html(''), status: 403 };
    });
  await assert.rejects(api.access({ url, action: 'read' }), /SITE_DENIED/);
});

test('search waits for pending results and releases its network scope', async () => {
  let scope: AbortSignal | undefined;
  const api = runtime(policy({}), undefined, async (dest, signal) => {
    scope = signal;
    if (dest.pathname === '/') return html(`
      <form><input name="q"></form><p>Ready</p>
      <script>
        document.querySelector('form').onsubmit = async event => {
          event.preventDefault();
          const p = document.querySelector('p');
          p.textContent = 'Loading';
          p.textContent = await (await fetch('/data')).text();
        }
      </script>`);
    await new Promise(resolve => setTimeout(resolve, 300));
    return html('Found');
  });
  const result = await api.access({ url, action: 'search', query: 'book' });
  assert.equal(result.text, 'Found');
  assert.equal(scope?.aborted, true);
});

test('search waits for a control inserted after initial rendering', async () => {
  const api = runtime(policy({}), undefined, async dest => dest.pathname === '/'
    ? html(`<form action="/result"></form><script>
        setTimeout(() => document.querySelector('form').innerHTML = '<input name="q">', 300)
      </script>`)
    : html('<p>Matched</p>'));
  const result = await api.access({ url, action: 'search', query: 'book' });
  assert.equal(result.text, 'Matched');
});
