# sam-flows project constitution

## Terminology and writing

- Always load and read the [terminology guide](docs/TERMINOLOGY.md) before you interpret requests, explain the system, discuss design, write plans, or name interfaces.
- Use the exact terms from the [terminology guide](docs/TERMINOLOGY.md) in all discussions, plans, code descriptions, documentation, and UI text. Keep the exact spelling of existing commands, schema keys, and API fields when you refer to them.
- Ask the user to clarify when a request uses a term that does not adhere to the [terminology guide](docs/TERMINOLOGY.md) or has an unclear meaning. Do not guess the meaning before you make a decision.
- Ask the user to confirm any change to a term or its meaning. Give the current term, the proposed term, and the difference. Update the [terminology guide](docs/TERMINOLOGY.md) after confirmation.
- Write project prose in about 80% ASD-STE100 style. Use short sentences, active voice, and one instruction per sentence. Use simple words and keep precise technical terms where needed.

## Workflow definitions

- Group workflows that share a common purpose into an application. Keep workflows with their applications. Save each workflow file as a workflow template or a resolved workflow in YAML.
- Keep reusable operations in the shared catalog. Give each shared or application operation its own folder for its operation manifest and assets. Give each executor its own folder for its executor manifest, source, and tests.
- Give each operation one operation contract and one executor reference. Several operations can reference the same executor. Each workflow step names one operation. To replace an executor, update the operation manifest.
- Take hyperparameters from the developer or operator. Supply derived parameters during resolution. Start each run from a resolved workflow. Use data links to pass outputs between steps.

## Workflow execution

- Assign one runner to each run. A runner can manage several runs at the same time. Track progress for each run separately. Run the runner in scheduler mode (`serve`) to process queued runs.
- Use events to check which steps are ready. Wait for the required inputs. Apply the workflow rules for branches, loops, fan-out, and joins.
- Allow separate step executions to run at the same time within a run.
- Use a worker to run the executor and report the result. A worker can run locally or in another process. Use a common contract so supported runners can run the same executor.
- Track each step execution and its attempts. A retry starts another attempt for the same step execution. Recognize duplicate events before they create extra step executions.
- Save run state so the runner can resume after a restart.

## Authoring

- Treat AI output during authoring as a staged draft in dsh chat or a proposal in the workflow editor. Use the acceptance receipt to identify the staged draft that the operator accepted.

## Verification

- Agree with the user on the test groups before you finalize each implementation plan. Use a selection that the user already gave for the change.
- Record the selected checks in the plan. Report what ran, the results, and any missing prerequisites.
