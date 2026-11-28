# sam-flows project constitution

## Terminology and writing

- Read the [terminology guide](docs/TERMINOLOGY.md) before you interpret requests, explain the system, write plans, or name new interfaces.
- Use the same term for the same concept in requests, plans, code descriptions, documentation, and UI text. Keep the exact spelling of existing commands, schema keys, and API fields when you refer to them.
- Ask the developer to confirm a change in terminology when the change could affect the meaning. Give the current term, the proposed term, and the difference. Update the terminology guide after confirmation. If a request uses an ambiguous term, confirm its meaning before you make a decision that depends on it.
- Aim for about 80% ASD-STE100 style in project prose. Use short sentences, active voice, and one instruction per sentence. Use simple words and keep precise technical terms where needed.

## Workflow definitions

- Keep workflows with their applications. Save each workflow file as a YAML template or a resolved YAML document.
- Keep reusable operations in the shared catalog. Give each operation its own folder for its definition and assets. Give each executor its own folder for its source and tests.
- Give each operation a clear contract and one executor reference. Several operations can reference the same executor. Each workflow step names one operation. To replace an executor, update the operation definition.
- Take hyperparameters from the developer or operator. Supply derived parameters during resolution. Start each run from a resolved workflow. Use data links to pass outputs between steps.

## Workflow execution

- Assign one orchestrator to each run. An orchestrator can manage several runs at the same time. Track progress for each run separately.
- Use events to check which steps are ready. Wait for the required inputs. Apply the workflow rules for branches, loops, fan-out, and joins.
- Allow separate step executions to run at the same time within a run.
- Use a worker to run the executor and report the result. A worker can run locally or on another machine. Use a common contract so supported orchestrators can run the same executor.
- Track each step execution and its attempts. A retry starts another attempt for the same step execution. Recognize duplicate events before they create extra executions.
- Save run state so the orchestrator can resume after a restart.

## Authoring

- Treat model output during authoring as a draft. Use the acceptance receipt to identify what the operator accepted.

## Verification

- Agree with the developer on the test groups before you finalize each implementation plan. Use a selection that the developer already gave for the change.
- Record the selected checks in the plan. Report what ran, the results, and any missing prerequisites.
