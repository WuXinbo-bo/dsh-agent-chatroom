import type { Agent } from '@deepseek-ai/dsh-agent';
import { record, type DshEvent } from '../../shared/contracts.js';

export const GROUP_REQUEST_RETRIES = 3;
export const GROUP_RETRY_LIMIT_REASON = 'dsh-multichat:retry-limit';

/** The native policy still chooses eligible failures and backoff. Bound its
 * durable retry chain locally, including providers configured as `always`.
 * Cancelling here aborts the native backoff before another request is made. */
export function enforceGroupRetryBudget(agent: Pick<Agent, 'cancel'>, event: DshEvent) {
  const retry = record(event.data).retry;
  if (event.type !== 'llm/retry' || typeof retry !== 'number' || !Number.isInteger(retry) || retry <= GROUP_REQUEST_RETRIES) return false;
  agent.cancel({kind:'hook', reason:GROUP_RETRY_LIMIT_REASON}, {keepInbox:true});
  return true;
}
