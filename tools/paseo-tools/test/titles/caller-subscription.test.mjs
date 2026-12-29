import test from "node:test";
import assert from "node:assert/strict";
import {
  CALLER_RECONNECT_LIMIT,
  initialCallerSubscriptionState,
  callerSubscriptionInput,
  callerSubscriptionLive,
  callerSubscriptionFailure,
  retryCallerSubscription,
  observeCallerSubscriptionStatus,
} from "../../client/titles/caller-subscription.ts";

test("R6: a live caller subscription clears only the failure count, never its input identity", () => {
  const initial = initialCallerSubscriptionState();
  assert.deepEqual(callerSubscriptionInput(initial), { attempt: 0 });
  const failed = callerSubscriptionFailure(initial);
  assert.equal(failed.reconnect, true);
  assert.deepEqual(callerSubscriptionInput(failed.state), { attempt: 1 });
  assert.equal(failed.state.failures, 1);
  const live = callerSubscriptionLive(failed.state);
  assert.deepEqual(callerSubscriptionInput(live), { attempt: 1 }, "becoming live must not re-subscribe");
  assert.equal(live.failures, 0);
  assert.equal(live.exhausted, false);
  assert.equal(callerSubscriptionLive(live), live, "repeated live updates are stable");
});

test("R6: exhausting the bounded reconnect budget stops automatically until an explicit retry", () => {
  let state = initialCallerSubscriptionState();
  for (let index = 0; index < CALLER_RECONNECT_LIMIT; index += 1) {
    const step = callerSubscriptionFailure(state);
    assert.equal(step.reconnect, true, String(index));
    state = step.state;
  }
  assert.equal(state.failures, CALLER_RECONNECT_LIMIT);
  assert.equal(state.subscriptionId, CALLER_RECONNECT_LIMIT);
  const exhausted = callerSubscriptionFailure(state);
  assert.equal(exhausted.reconnect, false);
  assert.equal(exhausted.state.exhausted, true);
  assert.equal(exhausted.state.subscriptionId, CALLER_RECONNECT_LIMIT, "no automatic loop");
  // A repeated failure event after exhaustion must not advance the input or
  // arm another automatic loop before any live event arrives.
  const repeated = callerSubscriptionFailure(exhausted.state);
  assert.equal(repeated.reconnect, false);
  assert.equal(repeated.state.subscriptionId, CALLER_RECONNECT_LIMIT);
  assert.equal(repeated.state.exhausted, true);
  // An explicit retry consumes exactly one new subscription attempt and clears
  // both failure flags.
  const retried = retryCallerSubscription(exhausted.state);
  assert.equal(retried.subscriptionId, CALLER_RECONNECT_LIMIT + 1);
  assert.equal(retried.failures, 0);
  assert.equal(retried.exhausted, false);
});

test("R6: the observed live transition also clears an exhausted marker without another subscription", () => {
  let state = initialCallerSubscriptionState();
  for (let index = 0; index < CALLER_RECONNECT_LIMIT + 1; index += 1) {
    state = observeCallerSubscriptionStatus(state, "closed").state;
  }
  assert.equal(state.exhausted, true, "the bounded budget is spent");
  assert.equal(state.failures, CALLER_RECONNECT_LIMIT);
  assert.equal(state.subscriptionId, CALLER_RECONNECT_LIMIT, "one input per failure attempt");
  // A late live event from the already-open subscription must reset exhausted
  // and failures without changing subscriptionId, so it cannot cause a
  // duplicate subscribe or make the next failure immediately terminal.
  const lateLive = observeCallerSubscriptionStatus(state, "live");
  assert.equal(lateLive.reconnected, false);
  assert.deepEqual(callerSubscriptionInput(lateLive.state), { attempt: CALLER_RECONNECT_LIMIT });
  assert.equal(lateLive.state.failures, 0);
  assert.equal(lateLive.state.exhausted, false);
  // Once live, a further live observation is completely stable.
  const stable = observeCallerSubscriptionStatus(lateLive.state, "live");
  assert.equal(stable.reconnected, false);
  assert.equal(stable.state, lateLive.state);
  // After exhaustion, additional error/closed observations do not reconnect.
  const stopped = observeCallerSubscriptionStatus(state, "error");
  assert.equal(stopped.reconnected, false);
  assert.equal(stopped.state, state);
});
