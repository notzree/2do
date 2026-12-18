// Work in units of *additional* inference requests. These weights are policy,
// not dollar prices or a learned estimate of model accuracy. Auth, validation
// and review gates live outside the optimizer and cannot be traded for cost.
export const routingPolicy = {
  requestPenalty: 0.15,
  latencyPenalty: 0.05,
  missed: { time: 5, outline: 1, mailAction: 4 },
};

type Scores = Readonly<Record<string, number>>;
function probability(value: number | undefined) {
  // Unknown evidence must not suppress an extraction.
  return value !== undefined && value >= 0 && value <= 1 ? value : 1;
}

export function worthCalling(
  risk: number,
  loss: number,
  requests: number,
  serialSteps: number,
  policy = routingPolicy,
) {
  return (
    probability(risk) * loss >=
    policy.requestPenalty * requests + policy.latencyPenalty * serialSteps
  );
}

export const routingQuestions = [
  {
    typeId: "route:time",
    instructions:
      "Is there ANY date, time, duration, deadline or scheduling detail here, including relative phrases like tomorrow, before class, every week or for half an hour?",
  },
  {
    typeId: "route:outline",
    instructions:
      "Does this contain two or more independently checkable items or people under a shared action? Include implicit lists like 'buy gifts for Alice and Bob' or 'study chapters 3, 4 and 5'.",
  },
];

export function routeCapture(scores: Scores, policy = routingPolicy) {
  const time = Math.max(
    probability(scores["route:time"]),
    probability(scores["intent:deadline"]),
    probability(scores["intent:repeat"]),
    probability(scores["intent:alert"]),
  );
  return {
    timing: worthCalling(time, policy.missed.time, 1, 1, policy),
    outline: worthCalling(scores["route:outline"], policy.missed.outline, 1, 1, policy),
  };
}

// Only an informational message with no outstanding action, policy, or
// unresolved thread may bypass the agent. The caller enforces those gates.
export function informationalMail(scores: Scores, policy = routingPolicy) {
  const risk = Math.max(
    ...[
      "actionable_task",
      "new_event_or_meeting",
      "mutates_existing",
      "deadline_or_cutoff",
      "cancellation",
      "scheduling_request",
      "needs_reply",
      "needs_full_body",
    ].map((key) => probability(scores["email." + key])),
  );
  const confidence = Math.max(scores["email.digest_fyi"] ?? 0, scores["email.urgent_fyi"] ?? 0);
  return confidence >= 0.9 && !worthCalling(risk, policy.missed.mailAction, 1, 1, policy);
}
