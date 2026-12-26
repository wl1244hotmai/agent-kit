import { fetchOnce } from '../engines/http.js';
import { AccessError, type policy } from './policy.js';

export type Network = ReturnType<typeof network>;
export function network(origin: string, grant: ReturnType<typeof policy>, get = fetchOnce) {
  const signal = AbortSignal.timeout(20_000);
  let remaining = 40;
  let bytes = 0;
  async function request(url: URL) {
    grant.check(url, origin);
    signal.throwIfAborted();
    if (--remaining < 0) throw new AccessError('REQUEST_LIMIT');
    const response = await get(url, signal);
    bytes += response.body.length;
    if (bytes > 8 * 1024 * 1024) throw new AccessError('BYTE_LIMIT');
    if ([401, 403, 407, 429, 451].includes(response.status)) {
      throw new AccessError('SITE_DENIED: ' + response.status);
    }
    return response;
  }
  return { request, signal, check: (url: URL) => grant.check(url, origin) };
}

export async function document(url: URL, net: Network) {
  for (let hop = 0; hop <= 5; hop++) {
    const { body, headers, status } = await net.request(url);
    if ([301, 302, 303, 307, 308].includes(status) && headers.location) {
      url = new URL(headers.location, url);
      continue;
    }
    if (status < 200 || status >= 300) throw new AccessError('HTTP_STATUS: ' + status);
    const mime = headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if (mime === 'text/plain' || mime === 'application/json') {
      const escaped = body.toString().replaceAll('&', '&amp;').replaceAll('<', '&lt;');
      return { url, html: '<pre>' + escaped + '</pre>' };
    }
    if (mime !== 'text/html' && mime !== 'application/xhtml+xml') {
      throw new AccessError('UNSUPPORTED_CONTENT');
    }
    return { url, html: body.toString() };
  }
  throw new AccessError('REDIRECT_LIMIT');
}
