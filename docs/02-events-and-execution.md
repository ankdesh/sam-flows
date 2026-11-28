# Events and execution

The workflow core owns the execution cursor. Each operation starts after the prior operation has a committed result. Event delivery carries the request and its outcome between the core and the executor. [Architecture and YAML](01-architecture-and-yaml.md)

## Interfaces

| Interface | Contract |
|---|---|
| Executor catalog | Look up the manifest for an exact executor ID and version. Reject duplicate registrations. |
| Resolver dispatcher | Call an opted-in resolver with bound hyperparameters and the supplied preparation context. Return any missing hyperparameter values or a structured error. |
| Execution transport | Deliver a request to the exact executor and return its result or error. The local adapter supports cooperative cancellation. |
| Transactional run store | Preserve the pinned workflow, event sequence, pending dispatches, attempts, and outputs. Commit each transition and its pending dispatch together. |

An execution request carries the run ID, operation ID, attempt ID, stable operation key, exact executor identity, resolved hyperparameters, and materialized inputs. The executor returns typed JSON or a structured error. Use versioned JSON messages for `run.accepted`, `operation.requested`, `operation.succeeded`, `operation.failed`, `run.interrupted`, and terminal run events. Include an event ID, run ID, sequence, and timestamp. Operation events also carry the operation and attempt IDs.

## Dispatch sequence

1. At admission, pin the resolved document and verify every exact executor version. In one transaction, save the run and queue the first operation.
2. Prepare and validate the operation’s input data. Persist its dispatch claim before invoking the executor. There is at most one active operation per run.
3. Accept an operation outcome only for its current attempt. Validate the result against the declared output schema. A failed operation or invalid output stops advancement.
4. In one transaction, commit the validated result and queue the next operation or complete the run. A duplicate completion has no effect. A stale completion cannot advance the run.

### Cordis adapter

Use an awaited, typed Cordis request event. Each plugin owns its listener and catalog registration for its lifetime. Only the executor whose identity matches the request handles it. Treat a missing pinned executor as a dispatch failure. The host converts the outcome to a core completion event. The workflow list sets the order regardless of listener registration order. [Cordis event modes and listener lifecycle](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/framework/events.md)

Borrow fixed event routing, deduplication, and recovery practices from the Orchestrated preset in the spec2gds consumer checkout at `ai-assistant/profile/catalog/event-systems/spec-orchestrated.yaml`. Borrow pinned definitions and receipts from the fork’s Flow runtime. See `packages/workflow/event-system/README.md` and `packages/workflow/flow-runtime/README.md` in the dsh fork checkout.

## Persistence and recovery

Use SQLite for the pinned document, ordered events, pending requests, active attempt, and output values. Hold one exclusive runner lock per state directory. Store chat drafts separately so that the authoring profile can stay open during runs.

| Condition | Expected behavior |
|---|---|
| Restart before a dispatch claim | The operator can resume the queued operation. |
| Restart after a claim with no committed outcome | Mark the operation interrupted and show that its outcome is uncertain. |
| Restart after a committed result | Resume from the next pending operation or report the terminal result. Preserve the committed output. |
| Retry after an uncertain outcome | Require operator acknowledgement and an executor declared retry-safe. Reuse the stable operation key and allocate a new attempt ID. |
| Interrupted executor is unsafe to retry | The operator can abandon the run and inspect the executor’s effects. |
| Confirmed failure | End the run and expose the diagnostic. |
| Timeout or cancellation after dispatch | Distinguish a confirmed stop from an uncertain outcome. |

V1 performs no automatic retries. Report the workflow digest, run and operation IDs, executor version, attempt, elapsed time, and error code. An event that confirms delivery only shows that the executor received a request. Advancing the workflow requires a committed outcome.

## Later hosts

A standalone Python host can implement the same interfaces with local executors. An HTTP host can carry the same request and completion envelopes to authenticated workers. Use the same conformance fixtures for ordering, duplicate delivery, invalid outputs, and restart recovery.

See [Authoring and delivery](03-authoring-and-delivery.md) for the operator commands and integration checks.
