/**
 * Reconnect state for the panel's caller-scoped subscription.
 *
 * The subscription input is separate from the reconnect counter: a successful
 * connection clears only the failure count, so it never re-subscribes or feeds
 * itself back into the input. Exhausting the bounded retry budget is terminal
 * until the caller explicitly asks to retry again.
 */
export const CALLER_RECONNECT_LIMIT = 5;

export interface CallerSubscriptionState {
  /** Changes only when a reconnect is actually requested. */
  subscriptionId: number;
  /** Consecutive automatic failures; 0 after a live connection. */
  failures: number;
  /** True once the bounded reconnect budget is spent and no timer is armed. */
  exhausted: boolean;
}

export function initialCallerSubscriptionState(): CallerSubscriptionState {
  return { subscriptionId: 0, failures: 0, exhausted: false };
}

export function callerSubscriptionInput(state: CallerSubscriptionState): { attempt: number } {
  return { attempt: state.subscriptionId };
}

export function callerSubscriptionLive(state: CallerSubscriptionState): CallerSubscriptionState {
  // A late live event (for example an explicit retry succeeding after the
  // budget was spent) must clear both the failure count and the terminal
  // marker. Keeping `exhausted` set behind a live subscription would make the
  // next failure look terminal on arrival and suppress a legitimate retry.
  return state.failures === 0 && !state.exhausted
    ? state
    : { ...state, failures: 0, exhausted: false };
}

export function callerSubscriptionFailure(state: CallerSubscriptionState): {
  state: CallerSubscriptionState;
  reconnect: boolean;
} {
  if (state.exhausted || state.failures >= CALLER_RECONNECT_LIMIT) {
    return { state: state.exhausted ? state : { ...state, exhausted: true }, reconnect: false };
  }
  return {
    state: { subscriptionId: state.subscriptionId + 1, failures: state.failures + 1, exhausted: false },
    reconnect: true,
  };
}

/** Request one more subscription attempt after an explicit retry trigger. */
export function retryCallerSubscription(state: CallerSubscriptionState): CallerSubscriptionState {
  return { subscriptionId: state.subscriptionId + 1, failures: 0, exhausted: false };
}

/**
 * Confirms a ready event for one subscription attempt. Only the event whose
 * echoed attempt matches the current input may mark the connection live and
 * clear the failure budget; a late event from an older attempt changes
 * nothing, so it cannot reset retries that belong to the newer attempt.
 */
export function callerSubscriptionReady(
  state: CallerSubscriptionState,
  attempt: number,
): { state: CallerSubscriptionState; confirmed: boolean; recovered: boolean } {
  if (attempt !== state.subscriptionId) return { state, confirmed: false, recovered: false };
  const recovered = attempt > 0 || state.failures > 0 || state.exhausted;
  return { state: callerSubscriptionLive(state), confirmed: true, recovered };
}

export type CallerSubscriptionStatus = "connecting" | "live" | "closed" | "error";

/**
 * Applies one subscription status observation. A live connection clears the
 * failures/exhausted flags only; it never moves the subscription input. A
 * closed/errored connection consumes one bounded reconnect step, and once the
 * budget is spent it stays terminal until `retryCallerSubscription`.
 */
export function observeCallerSubscriptionStatus(
  state: CallerSubscriptionState,
  status: CallerSubscriptionStatus,
): { state: CallerSubscriptionState; reconnected: boolean } {
  if (status === "live") return { state: callerSubscriptionLive(state), reconnected: false };
  if (status !== "error" && status !== "closed") return { state, reconnected: false };
  if (state.exhausted) return { state, reconnected: false };
  const step = callerSubscriptionFailure(state);
  return { state: step.state, reconnected: step.reconnect };
}
