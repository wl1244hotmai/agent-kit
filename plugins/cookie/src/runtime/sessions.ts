import type { fetchOnce } from '../engines/http.js';
import { AccessError } from './policy.js';

export type LoginWindow = {
  ready: Promise<void>;
  closed: Promise<void>;
  get: typeof fetchOnce;
  close(): Promise<void>;
};

type Session = {
  origin: string;
  state: 'pending' | 'ready';
  controller: AbortController;
  window?: LoginWindow;
  deadline: number;
  timer?: NodeJS.Timeout;
};

function originOf(url: URL) {
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new AccessError('DESTINATION_DENIED');
  }
  return url.origin;
}

// A window may still be launching, or a transport may be slow to observe cancellation.
async function cancellable<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([task, cancelled]);
  } finally {
    signal.removeEventListener('abort', abort!);
  }
}

export function sessions(open: (url: URL, signal: AbortSignal) => Promise<LoginWindow>, pendingMs = 180_000, ttlMs = 900_000) {
  const entries = new Map<string, Session>();
  let closed = false;

  async function retire(entry: Session, reason = 'SESSION_CLOSED') {
    if (entries.get(entry.origin) !== entry) return;
    entries.delete(entry.origin);
    clearTimeout(entry.timer);
    entry.controller.abort(new AccessError(reason));
    const window = entry.window;
    entry.window = undefined;
    await window?.close().catch(() => {});
  }

  function arm(entry: Session, ms: number) {
    clearTimeout(entry.timer);
    entry.deadline = Date.now() + ms;
    entry.timer = setTimeout(() => void retire(entry), ms);
    entry.timer.unref();
  }

  function current(origin: string) {
    const entry = entries.get(origin);
    // Timers may run late when the event loop is busy.
    if (entry && Date.now() >= entry.deadline) {
      void retire(entry);
      return undefined;
    }
    return entry;
  }

  async function login(url: URL, caller?: AbortSignal): Promise<{ state: 'pending' | 'ready' }> {
    if (caller?.aborted) throw new AccessError('REQUEST_CANCELLED');
    if (closed) throw new AccessError('SESSION_CLOSED');
    const origin = originOf(url);
    const existing = current(origin);
    if (existing) return { state: existing.state };
    const entry: Session = { origin, state: 'pending', controller: new AbortController(), deadline: 0 };
    entries.set(origin, entry);
    arm(entry, pendingMs);
    const end = () => void retire(entry);
    // Only the call creating the window owns its launch. Once login returns,
    // the local session has its own lifetime, independent of the caller.
    const cancel = () => void retire(entry, 'REQUEST_CANCELLED');
    caller?.addEventListener('abort', cancel, { once: true });
    try {
      const opening = open(new URL(url.href), entry.controller.signal).then(window => {
        window.closed.then(end, end);
        window.ready.then(() => {
          if (current(origin) !== entry) return;
          entry.state = 'ready';
          arm(entry, ttlMs);
        }, end);
        // A pending login may have expired or been replaced before the opener resolved.
        if (current(origin) !== entry) return window.close().catch(() => {});
        entry.window = window;
      });
      await cancellable(opening, entry.controller.signal);
    } catch (error) {
      entry.controller.signal.throwIfAborted();
      await retire(entry);
      throw error instanceof AccessError ? error : new AccessError('LOGIN_UNAVAILABLE');
    } finally {
      caller?.removeEventListener('abort', cancel);
    }
    entry.controller.signal.throwIfAborted();
    return { state: entry.state };
  }

  function transport(url: URL): typeof fetchOnce {
    const origin = originOf(url);
    const entry = current(origin);
    if (!entry) throw new AccessError('LOGIN_REQUIRED');
    if (entry.state !== 'ready') throw new AccessError('LOGIN_PENDING');
    return async (target, caller, charge) => {
      const copy = new URL(target.href);
      if (originOf(copy) !== origin) throw new AccessError('DESTINATION_DENIED');
      if (current(origin) !== entry || !entry.window) throw new AccessError('SESSION_CLOSED');
      const signal = AbortSignal.any([caller, entry.controller.signal]);
      try {
        signal.throwIfAborted();
        const response = await cancellable(entry.window.get(copy, signal, charge), signal);
        if (current(origin) !== entry) throw new AccessError('SESSION_CLOSED');
        signal.throwIfAborted();
        return response;
      } catch (error) {
        if (signal.aborted) {
          throw signal.reason instanceof AccessError ? signal.reason : new AccessError('REQUEST_ABORTED');
        }
        throw error instanceof AccessError ? error : new AccessError('AUTHENTICATED_REQUEST_FAILED');
      }
    };
  }

  return {
    login,
    transport,
    signal(url: URL) {
      const entry = current(originOf(url));
      if (entry?.state !== 'ready') throw new AccessError('SESSION_CLOSED');
      return entry.controller.signal;
    },
    status(url: URL) {
      return { state: current(originOf(url))?.state ?? 'none' as const };
    },
    async logout(url: URL) {
      const entry = entries.get(originOf(url));
      if (entry) await retire(entry);
      return { state: 'none' as const };
    },
    async close() {
      closed = true;
      await Promise.all(Array.from(entries.values(), entry => retire(entry)));
    },
  };
}
