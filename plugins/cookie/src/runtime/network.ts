import { fetchOnce } from '../engines/http.js';
import { AccessError, type policy } from './policy.js';

export type Network = ReturnType<typeof network>;
export function network(origin: string, grant: ReturnType<typeof policy>, get = fetchOnce,
  session?: AbortSignal, caller?: AbortSignal) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000), ...(session ? [session] : [])]);
  // Cancelling one tool must never abort the shared login session or expose the client's reason.
  const cancel = () => controller.abort(new AccessError('REQUEST_CANCELLED'));
  if (caller?.aborted) cancel();
  else caller?.addEventListener('abort', cancel, { once: true });

  let remaining = 40;
  let bytesLeft = 8 * 1024 * 1024;

  function stop(error: unknown): never {
    controller.abort(error);
    // Preserve the first denial if an overlapping socket reports an abort error.
    throw signal.reason;
  }

  function check(url: URL) {
    signal.throwIfAborted();
    try {
      grant.check(url, origin);
    } catch (error) {
      stop(error);
    }
  }

  async function request(url: URL) {
    check(url);
    if (--remaining < 0) stop(new AccessError('REQUEST_LIMIT'));
    let streamed = 0;
    function charge(bytes: number) {
      signal.throwIfAborted();
      streamed += bytes;
      bytesLeft -= bytes;
      if (bytesLeft < 0) stop(new AccessError('BYTE_LIMIT'));
    }
    try {
      const response = await get(url, signal, charge);
      // Injected transports may return a buffered response without streaming.
      charge(Math.max(0, response.body.length - streamed));
      if ([401, 403, 407, 429, 451].includes(response.status)) {
        throw new AccessError('SITE_DENIED: ' + response.status);
      }
      return response;
    } catch (error) {
      stop(error);
    }
  }
  function close() {
    caller?.removeEventListener('abort', cancel);
    controller.abort();
  }

  return { request, signal, check, close };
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
