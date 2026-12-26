import assert from 'node:assert/strict';
import test from 'node:test';
import { InvalidSelector, snapshot } from '../src/engines/snapshot.js';

const page = new URL('https://example.org/docs/index.html');

test('extracts normalized text and ordered field values from the cleaned document', () => {
  const result = snapshot(page, `
    <title>News &amp; Events</title><style>private</style>
    <article><h1>Today</h1><p>One <b>event</b></p><p>Two<br>events</p>
      <script>private</script><template>private</template><noscript>private</noscript>
      <div hidden>private</div><div aria-hidden="true">private</div>
      <input value="private"><textarea>private</textarea><select><option>private</option></select>
    </article>`, { paragraphs: 'article p', missing: '.missing', all: 'article' });
  assert.deepEqual(result, {
    url: page.href,
    title: 'News & Events',
    text: 'Today One event Two events',
    links: [],
    fields: { paragraphs: ['One event', 'Two events'], missing: [], all: ['Today One event Two events'] },
  });
});

test('links use the first base URL and exclude credentials and non-web URLs', () => {
  const result = snapshot(page, `
    <base href="../guide/"><base href="https://ignore.invalid/">
    <a href="start?x=1&amp;y=2">Get <strong>started</strong></a>
    <a href="//example.net/">Other</a>
    <a href="https://user:secret@example.org/">Login</a>
    <a href="javascript:alert(1)">Script</a><a href="file:///etc/">Files</a>
    <a href="mailto:user@example.net">Email</a><a href="https://[">Bad</a>`);
  assert.deepEqual(result.links, [
    { text: 'Get started', url: 'https://example.org/guide/start?x=1&y=2' },
    { text: 'Other', url: 'https://example.net/' },
  ]);
  assert.deepEqual(result.fields, {});
  assert.equal(snapshot(page, '<a href="faq">FAQ</a>').links[0]?.url, 'https://example.org/docs/faq');
  assert.deepEqual(snapshot(page, '<base href="https://user:pw@example.org"><a href="x">X</a>').links, []);
  assert.throws(() => snapshot(new URL('https://user:secret@example.org/'), ''), /Invalid page URL/);
});

test('invalid selectors cannot inject HTML or disclose selector contents in errors', () => {
  for (const selector of ['', '  ', '[]private', '<div>private</div>', ':unsupported']) {
    assert.throws(() => snapshot(page, '<p>public</p>', { title: selector }),
      (error: unknown) => error instanceof InvalidSelector && error.message === 'Invalid CSS selector');
  }
});

test('limits text, field counts per selector, and link sizes without truncating URLs', () => {
  const long = 'x'.repeat(400);
  const html = `<title>${long}</title><a href="/${long.repeat(6)}">Too long</a>`
    + `<a href="/valid">${long}</a>`.repeat(35);
  const result = snapshot(page, html, { links: 'a[href="/valid"]' });
  assert.equal(result.title.length, 300);
  assert.equal(result.text.length, 12_000);
  assert.equal(result.links.length, 30);
  assert.ok(result.links.every(link => link.url === 'https://example.org/valid' && link.text.length === 300));
  assert.deepEqual(result.fields.links, Array(10).fill('x'.repeat(300)));
});
