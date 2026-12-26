import type { Action, Input } from '../runtime/policy.js';

export type Step = { op: 'wait' | 'search' | 'next'; selector?: string };
export type Plan =
  | { engine: 'http'; url?: string }
  | { engine: 'browser'; url?: string; steps?: Step[] };

// Trusted, locally compiled handlers plan an action. All I/O belongs to the runtime.
type Handler = (input: Readonly<Input>) => Plan;
export type Adapters = ReadonlyMap<string, Partial<Record<Action, Plan | Handler>>>;

export const adapters: Adapters = new Map([
  ['https://news.ycombinator.com', {
    next: { engine: 'browser', steps: [{ op: 'next', selector: 'a.morelink' }] },
  }],
]);

export function choose(input: Input, registry: Adapters) {
  const entry = registry.get(new URL(input.url).origin)?.[input.action];
  if (entry !== undefined) {
    const plan = typeof entry === 'function' ? entry(input) : entry;
    return { strategy: 'adapter', plan } as const;
  }
  const plan: Plan = input.action === 'next' || input.action === 'search'
    ? { engine: 'browser', steps: [{ op: input.action, selector: input.selector }] }
    : { engine: 'http' };
  return { strategy: 'generic', plan } as const;
}
