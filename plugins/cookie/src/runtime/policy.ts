import { z } from 'zod';

const actions = ['read', 'extract', 'search', 'next'] as const;
const selector = z.string().trim().min(1).max(200);
export const loginSchema = z.strictObject({ url: z.string().max(4096).url() });
export const accessSchema = loginSchema.extend({
  action: z.enum(actions),
  auth: z.enum(['anonymous', 'authenticated']).default('anonymous'),
  query: z.string().trim().min(1).max(500).optional(),
  selector: selector.optional(),
  fields: z.record(z.string().regex(/^[a-zA-Z][\w-]{0,39}$/), selector)
    .refine(f => Object.keys(f).length > 0 && Object.keys(f).length <= 12).optional(),
});
export type Input = z.output<typeof accessSchema>;
export type Action = Input['action'];
const caps = [...actions, 'http', 'browser'] as const;
export type Capability = typeof caps[number];

export class AccessError extends Error {}

// Only the local host sets grants. Neither a tool argument nor an adapter grants access.
export function policy(env: NodeJS.ProcessEnv = process.env) {
  const allowed = env.COOKIE_CAPABILITIES === undefined
    ? [...caps] : z.array(z.enum(caps)).parse(split(env.COOKIE_CAPABILITIES));
  const origins = env.COOKIE_ORIGINS === undefined ? undefined : split(env.COOKIE_ORIGINS);
  for (const origin of origins ?? []) {
    if (new URL(origin).origin !== origin) throw new Error('Expected exact origins');
  }
  const entries = new Map<string, string>();
  for (const entry of split(env.COOKIE_LOGIN_URLS ?? '')) {
    const url = URL.parse(entry);
    if (!url || url.protocol !== 'https:' || url.port || url.username || url.password
        || entry.includes('?') || entry.includes('#') || url.href.length > 4096
        || !/^[a-z0-9.-]+$/.test(url.hostname) || entries.has(url.origin)) {
      throw new Error('Expected one HTTPS login URL per origin, without credentials, query or fragment');
    }
    entries.set(url.origin, url.href);
  }
  return {
    authorizeSession(url: URL, opening = false) {
      this.check(url);
      const entry = entries.get(url.origin);
      if (!entry) throw new AccessError('LOGIN_UNAVAILABLE');
      this.require('browser');
      if (opening && url.href !== entry) throw new AccessError('LOGIN_URL_DENIED');
    },
    require(cap: Capability) {
      if (!allowed.includes(cap)) throw new AccessError('CAPABILITY_DENIED: ' + cap);
    },
    check(url: URL, origin?: string) {
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
          || url.port || url.href.length > 4096 || (origin && url.origin !== origin)
          || (origins && !origins.includes(url.origin))) {
        throw new AccessError('DESTINATION_DENIED');
      }
    },
  };
}

function split(value: string) {
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

export function checkInput(input: Input) {
  if ((input.action === 'search') !== !!input.query) throw new AccessError('INVALID_QUERY');
  if (input.action === 'extract' && !input.fields) throw new AccessError('FIELDS_REQUIRED');
  if (input.selector && input.action !== 'next' && input.action !== 'search') {
    throw new AccessError('UNEXPECTED_SELECTOR');
  }
}
