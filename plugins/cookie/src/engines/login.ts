import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { chromium, type Browser } from 'playwright';
import { AccessError } from '../runtime/policy.js';
import type { LoginWindow } from '../runtime/sessions.js';
import { isPublicAddress, sessionGet } from './http.js';

export async function openLogin(url: URL, signal: AbortSignal): Promise<LoginWindow> {
  if (isIP(url.hostname) || /(^|\.)(localhost|local|internal)\.?$/i.test(url.hostname)) {
    throw new AccessError('DESTINATION_DENIED');
  }
  const addresses = await lookup(url.hostname, { all: true });
  if (!addresses[0] || addresses.some(a => !isPublicAddress(a.address))) {
    throw new AccessError('DNS_OR_DESTINATION_DENIED');
  }
  const ip = addresses.find(a => a.family === 4)?.address ?? '[' + addresses[0].address + ']';
  signal.throwIfAborted();
  const browser = await chromium.launch({
    executablePath: process.env.COOKIE_CHROMIUM_PATH,
    headless: false,
    chromiumSandbox: true,
    timeout: 10_000,
    args: [
      '--no-proxy-server', '--disable-quic', '--dns-prefetch-disable',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--host-resolver-rules=MAP ' + url.hostname + ' ' + ip + ', MAP * ~NOTFOUND',
    ],
  }).catch(() => { throw new AccessError('BROWSER_UNAVAILABLE'); });
  if (signal.aborted) {
    await browser.close();
    throw new AccessError('SESSION_CLOSED');
  }
  const cancel = () => { void browser.close().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    return await loginWindow(url, browser);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

// The human sign-in tab and the local confirmation tab share an isolated, non-persistent
// context. No web page can trigger an MCP action or see the confirmation tab's DOM.
export async function loginWindow(url: URL, browser: Browser): Promise<LoginWindow> {
  const close = () => browser.close().catch(() => {});
  const closed = new Promise<void>(resolve => browser.once('disconnected', () => resolve()));
  try {
    const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
    const panel = await context.newPage();
    await panel.setContent(`<meta charset="utf-8"><title>Cookie · 本机临时会话</title>
      <style>body{font:18px/1.7 system-ui;max-width:38em;margin:10vh auto;padding:1em}
      button{font:inherit;padding:.4em 1em}strong{overflow-wrap:anywhere}</style>
      <h1>Cookie · 本机临时会话</h1><strong></strong>
      <p>在另一个标签页手动登录，关闭该标签页后回到这里。确认后，本机 Agent 可在当前站点访问登录后的页面，最长 15 分钟。只授权你信任的站点和任务。</p>
      <button disabled>允许临时访问</button>
      <p>关闭此窗口即可清除本机会话。</p>`);
    await panel.locator('strong').evaluate((el, origin) => { el.textContent = origin; }, url.origin);
    const tab = await context.newPage();
    panel.on('close', () => { void close(); });
    context.on('page', extra => { void extra.close().catch(() => {}); });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', async route => {
      // A popup's initial request can arrive before its frame exists. Reject
      // any request without an established owner, even during browser shutdown.
      try {
        const req = route.request();
        const dest = new URL(req.url());
        if (dest.origin === url.origin && !dest.username && !dest.password &&
            ['GET', 'POST', 'HEAD'].includes(req.method()) && req.frame().page() === tab) {
          await route.continue();
          return;
        }
      } catch {
        // Closing a tab can also cancel the route while it is being inspected.
      }
      await route.abort().catch(() => {});
    });
    // Browser redirects can skip Playwright routing. Apply Chromium's ordered
    // URL filter to the sign-in tab as well, including redirected destinations.
    const cdp = await context.newCDPSession(tab);
    await cdp.send('Network.enable');
    await cdp.send('Network.setBlockedURLs', {
      urlPatterns: [{ urlPattern: url.origin + '/*', block: false }], urls: ['*'],
    });
    const done = new Promise<void>(resolve => tab.once('close', () => resolve()));
    const response = await tab.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    if (!response?.ok() || new URL(tab.url()).origin !== url.origin) throw new AccessError('LOGIN_FAILED');
    const ready = done.then(async () => {
      await panel.bringToFront();
      await panel.evaluate(() => new Promise<void>(resolve => {
        const button = document.querySelector('button')!;
        button.disabled = false;
        button.onclick = event => {
          if (!event.isTrusted) return;
          button.disabled = true;
          button.textContent = '已授权 · 关闭窗口可清除';
          resolve();
        };
      }));
      if (!(await context.cookies()).some(cookie => !cookie.partitionKey)) throw new AccessError('LOGIN_REQUIRED');
    });
    return { ready, closed, get: sessionGet(url.origin, context), close };
  } catch {
    await close();
    throw new AccessError('LOGIN_FAILED');
  }
}
