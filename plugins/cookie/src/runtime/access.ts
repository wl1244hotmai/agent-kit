import { adapters, choose, validatePlan, type Adapters } from '../adapters/index.js';
import { browse } from '../engines/browser.js';
import type { fetchOnce } from '../engines/http.js';
import { snapshot } from '../engines/snapshot.js';
import { document, network } from './network.js';
import { AccessError, accessSchema, checkInput, loginSchema, policy } from './policy.js';

export function runtime(grant = policy(), registry: Adapters = adapters, get?: typeof fetchOnce) {
  return {
    login(raw: unknown) {
      const { url } = loginSchema.parse(raw);
      grant.check(new URL(url));
      // No profile access or persistence. Never downgrade an authenticated request.
      throw new AccessError('LOGIN_UNAVAILABLE');
    },
    async access(raw: unknown) {
      const input = Object.freeze(accessSchema.parse(raw));
      const start = new URL(input.url);
      grant.check(start);
      grant.require(input.action);
      if (input.fields) grant.require('extract');
      checkInput(input);
      const { strategy, plan } = choose(input, registry);
      grant.require(plan.engine);
      validatePlan(input, plan);
      const target = new URL(plan.url ?? start.href, start);
      const net = network(start.origin, grant, get);
      try {
        const page = plan.engine === 'http'
          ? await document(target, net)
          : await browse(target, input, plan.steps ?? [], net);
        const data = snapshot(page.url, page.html, input.fields);
        // Render empty JavaScript shells only after a successful generic HTTP response.
        if (strategy === 'generic' && plan.engine === 'http' && !data.text && /<script\b/i.test(page.html)) {
          grant.require('browser');
          const rendered = await browse(page.url, input, [], net);
          return { strategy, engine: 'browser', ...snapshot(rendered.url, rendered.html, input.fields) };
        }
        return { strategy, engine: plan.engine, ...data };
      } finally {
        net.close();
      }
    },
  };
}
