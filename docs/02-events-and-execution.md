# Events and execution

The runner engine tracks run state, routes transitions, and dispatches step executions to workers. Event records persist every state change so runs can recover after a restart. See [Architecture and YAML](01-architecture-and-yaml.md) and the [terminology guide](TERMINOLOGY.md).

## Interfaces

| Component | Contract |
|---|---|
| Catalog | Read operation manifests, executor manifests, and application operations from the catalog directories. |
| Run store | Save runs, step executions, join buffers, and ordered events atomically per state directory. |
| Scheduler lock | Hold one exclusive `scheduler.lock` (`flock`) per `WORKFLOW_STATE` directory while `serve` runs. |
| Worker | Snapshot executor files, verify generated programs, execute the runtime process, and return a worker result. |

## Worker contract

The runner sends a JSON worker request matching `schemas/v2/request.schema.json` with `type: "execute"`. The request includes `runId`, `stepId`, `operationId`, `executorId`, `executionId`, `attemptId`, `inputs`, `hyperparameters`, `derivedParameters`, `operationDirectory`, `workflowDirectory`, and `outputDirectory`.

The worker returns a JSON worker result matching `schemas/v2/result.schema.json` with `type: "result"`:

- On success, `status` is `"succeeded"` with `outputs`.
- On stop or error, `status` is `"failed"`, `"interrupted"`, or `"cancelled"` with `error: {code, message}`.

## Run and step execution flow

1. When a resolved workflow is admitted, the runner validates workflow inputs, creates a `queued` run, records `run.accepted`, and queues the `entry` step execution as `ready` (`step.ready`).
2. The scheduler dispatches ready step executions up to its concurrency limit. Before invoking the worker, it validates inputs, hyperparameters, and derived parameters, verifies any generated Python programs, records `attemptId` and `executorDigest`, sets the step execution to `active`, sets the run to `running`, and records `step.dispatched`.
3. When a worker returns a result for the current attempt, the runner ignores duplicate or stale completions. For `succeeded`, it validates `outputs` against the operation contract, records `step.succeeded`, and evaluates outgoing transitions.
4. Transition routing handles conditional `when` / `otherwise` branches, `each` fan-out arrays, `join.required` with `joinKey`, and back edges while enforcing `hyperparameters.limits`.
5. When no step executions remain `ready` or `active`, the runner settles the run as `succeeded`, `interrupted`, `cancelled`, or `failed` (for example, `INCOMPLETE_JOIN`), and records the terminal run event.

## Persistence and recovery

Runners store run state in SQLite (`dsh` / Node) or local files (Python) inside `WORKFLOW_STATE`.

| Condition | Behavior |
|---|---|
| Restart with `ready` step executions | `resume` continues dispatching ready step executions from saved run state. |
| Restart with `active` step executions | Recovery marks active step executions `interrupted` (`OUTCOME_UNKNOWN`) and sets the run to `interrupted`. |
| Retry after interruption | `retry RUN --execution ID --acknowledge` requires `retrySafe: true` on the operation, resets the step execution to `ready`, records `step.retry`, and starts a new attempt. |
| Abandon interrupted run | `abandon RUN` sets an interrupted run to `abandoned` and records `run.abandoned`. |
| Cancel run | `cancel RUN` stops active attempts, cancels `ready` step executions, and settles the run as `cancelled`. |
| Duplicate or stale completion | The runner accepts a result only when the step execution is `active` and `attemptId` matches its latest attempt. |

All runners pass the same conformance tests (`npm run test:conformance`) for ordering, fan-out, joins, back edges, duplicate completions, invalid outputs, limits, and crash recovery.

See [Authoring and delivery](03-authoring-and-delivery.md) for authoring and operator commands.
