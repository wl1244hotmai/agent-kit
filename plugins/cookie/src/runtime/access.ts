import { adapters, choose, validatePlan, type Adapters } from '../adapters/index.js';
import { browse } from '../engines/browser.js';
import type { fetchOnce } from '../engines/http.js';
import { snapshot } from '../engines/snapshot.js';
import { document, network } from './network.js';
import { openLogin } from '../engines/login.js';
import { sessions } from './sessions.js';
import { AccessError, accessSchema, checkInput, loginSchema, policy } from './policy.js';

export function runtime(grant = policy(), registry: Adapters = adapters, get?: typeof fetchOnce,
  account = sessions(openLogin)) {
  function sessionURL(raw: unknown, opening = false) {
    const url = new URL(loginSchema.parse(raw).url);
    grant.authorizeSession(url, opening);
    return url;
  }
  return {
    login: (raw: unknown, caller?: AbortSignal) => account.login(sessionURL(raw, true), caller),
    status: (raw: unknown) => account.status(sessionURL(raw)),
    logout: (raw: unknown) => account.logout(sessionURL(raw)),
    close: () => account.close(),
    async access(raw: unknown, caller?: AbortSignal) {
      if (caller?.aborted) throw new AccessError('REQUEST_CANCELLED');
      const input = Object.freeze(accessSchema.parse(raw));
      const start = new URL(input.url);
      grant.check(start);
      grant.require(input.action);
      if (input.fields) grant.require('extract');
      checkInput(input);
      let transport = get;
      let session: AbortSignal | undefined;
      if (input.auth === 'authenticated') {
        grant.authorizeSession(start);
        transport = account.transport(start);
        session = account.signal(start);
      }
      const { strategy, plan } = choose(input, registry);
      grant.require(plan.engine);
      validatePlan(input, plan);
      const target = new URL(plan.url ?? start.href, start);
      const net = network(start.origin, grant, transport, session, caller);
      try {
        const page = plan.engine === 'http'
          ? await document(target, net)
          : await browse(target, input, plan.steps ?? [], net);
        net.signal.throwIfAborted();
        const data = snapshot(page.url, page.html, input.fields);
        // Render empty JavaScript shells only after a successful generic HTTP response.
        if (strategy === 'generic' && plan.engine === 'http' && !data.text && /<script\b/i.test(page.html)) {
          grant.require('browser');
          const rendered = await browse(page.url, input, [], net);
          net.signal.throwIfAborted();
          return { strategy, engine: 'browser', ...snapshot(rendered.url, rendered.html, input.fields) };
        }
        return { strategy, engine: plan.engine, ...data };
      } finally {
        net.close();
      }
    },
  };
}
