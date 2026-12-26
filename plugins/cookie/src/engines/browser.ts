import { chromium, errors, type Page, type Route } from 'playwright';
import type { Step } from '../adapters/index.js';
import type { Network } from '../runtime/network.js';
import { AccessError, type Input } from '../runtime/policy.js';

const controls = {
  search: 'input[type="search"],input[name="q"],input[name="search"],[role="search"] input',
  next: 'a[rel~="next"],button[rel~="next"],[aria-label="Next" i],a.next,button.next',
};

async function interact(page: Page, input: Input, step: Step, signal: AbortSignal) {
  signal.throwIfAborted();
  if (step.op === 'wait') {
    if (!step.selector) throw new AccessError('MISSING_SELECTOR');
    await page.locator('css=' + step.selector).first().waitFor();
    return;
  }
  if (step.op !== input.action) throw new AccessError('ACTION_DENIED');
  const selector = step.selector ?? controls[step.op];
  // Only use CSS in the DOM, never interpret a caller string as a Playwright expression.
  const element = await page.waitForFunction(({ selector, next }) => {
    const match = document.querySelector(selector);
    return match ?? (next ? Array.from(document.querySelectorAll('a,button'))
      .find(e => /^(next( page)?|下一页|下页|›|»|→)\s*[›»→]?$/i.test(e.textContent?.trim() ?? '')) : null);
  }, { selector, next: step.op === 'next' && !step.selector }, { timeout: 2500 }).catch(error => {
    if (error instanceof errors.TimeoutError) throw new AccessError('CONTROL_NOT_FOUND');
    throw error;
  });
  const control = element.asElement();
  if (!control) throw new AccessError('CONTROL_NOT_FOUND');
  const before = await page.evaluate(() => [location.href, document.body.innerText.slice(0, 12000)]);
  if (step.op === 'search') {
    if (!await control.evaluate(e => e.matches('input[type="search"],input[type="text"],input:not([type])'))) {
      throw new AccessError('INVALID_SEARCH_INPUT');
    }
    signal.throwIfAborted();
    await control.fill(input.query!);
    signal.throwIfAborted();
    await control.press('Enter');
  } else {
    if (!await control.evaluate(e => e.matches('a[href],button,[role="button"]'))) {
      throw new AccessError('INVALID_NEXT_CONTROL');
    }
    signal.throwIfAborted();
    await control.click();
  }
  await page.waitForFunction(([url, text]) => document.readyState !== 'loading' &&
    (location.href !== url || document.body.innerText.slice(0, 12000) !== text), before);
  await page.waitForLoadState('domcontentloaded');
}

export async function browse(url: URL, input: Input, steps: Step[], net: Network) {
  net.check(url);
  const browser = await chromium.launch({
    executablePath: process.env.COOKIE_CHROMIUM_PATH,
    chromiumSandbox: true,
    timeout: 10_000,
    // No direct browser egress. Every permitted network response is fulfilled below.
    proxy: { server: 'http://127.0.0.1:0', bypass: '<-loopback>' },
    args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--disable-quic', '--dns-prefetch-disable', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
  }).catch(() => {
    net.signal.throwIfAborted();
    throw new AccessError('BROWSER_UNAVAILABLE');
  });
  const stop = () => { void browser.close().catch(() => {}); };
  net.signal.addEventListener('abort', stop, { once: true });
  let failure: Error | undefined;
  try {
    net.signal.throwIfAborted();
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    context.setDefaultTimeout(5000);
    await context.routeWebSocket('**/*', socket => socket.close());
    const page = await context.newPage();
    context.on('page', popup => { void popup.close().catch(() => {}); });
    const pending = new Set<Promise<void>>();
    let sealed = false;
    async function serve(route: Route) {
      const req = route.request();
      try {
        if (failure) return await route.abort();
        const dest = new URL(req.url());
        if (req.method() !== 'GET') throw new AccessError('METHOD_DENIED');
        if (req.isNavigationRequest()) {
          if (req.frame() !== page.mainFrame()) return await route.abort();
        } else if (dest.origin !== url.origin ||
            !['script', 'stylesheet', 'xhr', 'fetch'].includes(req.resourceType())) {
          return await route.abort();
        }
        const response = await net.request(dest);
        // Chromium can follow a fulfilled redirect outside the routing hook.
        if (response.status >= 300 && response.status < 400) throw new AccessError('BROWSER_REDIRECT_DENIED');
        if (req.isNavigationRequest() && response.status >= 400) {
          throw new AccessError('HTTP_STATUS: ' + response.status);
        }
        await route.fulfill(response);
      } catch (error) {
        failure ??= error instanceof AccessError ? error : new AccessError('BROWSER_REQUEST_FAILED');
        net.close();
        await route.abort().catch(() => {});
      }
    }
    await context.route('**/*', async route => {
      if (sealed) return route.abort().catch(() => {});
      const task = serve(route);
      pending.add(task);
      try {
        await task;
      } finally {
        pending.delete(task);
      }
    });
    // Let the page consume responses and schedule any dependent requests before
    // reading its DOM. The shared network deadline also bounds chained requests.
    async function settle() {
      do {
        await Promise.all(pending);
        if (failure) throw failure;
        net.signal.throwIfAborted();
        await page.evaluate(() => new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      } while (pending.size);
      if (failure) throw failure;
    }
    net.signal.throwIfAborted();
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    for (const step of steps) {
      await settle();
      await interact(page, input, step, net.signal);
    }
    await page.waitForFunction(() => document.body?.innerText.trim().length > 0);
    await settle();
    sealed = true;
    const final = new URL(page.url());
    net.check(final);
    const html = await page.content();
    if (failure) throw failure;
    if (html.length > 2 * 1024 * 1024) throw new AccessError('DOM_LIMIT');
    return { url: final, html };
  } catch (error) {
    if (net.signal.reason instanceof AccessError) throw net.signal.reason;
    throw failure ?? (error instanceof AccessError ? error : new AccessError('BROWSER_ACTION_FAILED'));
  } finally {
    net.signal.removeEventListener('abort', stop);
    await browser.close();
  }
}
