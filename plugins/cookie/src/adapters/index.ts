import { AccessError } from '../runtime/policy.js';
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

// Reject invalid plans before any network operation. A supplied selector narrows the
// request and cannot be discarded, even when an adapter has a preferred control.
export function validatePlan(input: Input, plan: Plan) {
  const steps = plan.engine === 'browser' ? plan.steps ?? [] : [];
  if (steps.length > 8) throw new AccessError('STEP_LIMIT');
  const interactions = steps.filter(step => step.op !== 'wait');
  const expected = input.action === 'search' || input.action === 'next';
  if (plan.engine === 'browser' && (interactions.length !== Number(expected)
      || interactions.some(step => step.op !== input.action))) {
    throw new AccessError('ACTION_DENIED');
  }
  if (steps.some(step => step.op === 'wait' && !step.selector?.trim())) {
    throw new AccessError('MISSING_SELECTOR');
  }
  if (input.selector && interactions[0]?.selector !== input.selector) {
    throw new AccessError('SELECTOR_CONFLICT');
  }
}
