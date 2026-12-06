# sam-flows terminology

Use these terms in all discussions, requests, plans, documentation, code descriptions, and UI text. Follow the [project constitution](../AGENTS.md) when a term is unclear or needs a change.

## Workflow definitions

| Term | Meaning | Example |
|---|---|---|
| **Application** | A collection of workflows used for a common purpose. An application can own application operations and use the shared catalog. | `log-analysis` is one application with workflows for format detection, stats, and reporting. |
| **Workflow** | A set of workflow steps and transitions that define how work moves between them. Each saved workflow uses one YAML kind: either a workflow template or a resolved workflow. | Parse a log, calculate metrics, and save a report. |
| **Workflow file** | The YAML file that stores a workflow. | `applications/log-analysis/workflows/log-report/template.yaml` stores the log report template. |
| **Workflow key** | The workspace-relative path that identifies a workflow file in the editor and HTTP API. | `log-analysis/workflows/log-report/template.yaml` is the workflow key when the workspace is `applications/`. |
| **Workflow configuration** | The top-level workflow metadata and rules (`application`, `info`, `entry`, `inputs`, and `hyperparameters.limits`). | Set the application, entry step, and run execution limit in workflow configuration. |
| **Workflow step** | A named entry in a workflow. It names one operation. The same operation can appear in more than one step. | The `parse` step uses the `parse-log` operation. |
| **Step ID** | The internal identifier (`id`) that YAML and the runner use for a step. | The workflow uses `parse` to identify its parsing step. |
| **Step name** | The readable name shown in the editor. The editor stores it in `layout.<stepId>.label`. | Rename `Parse log` to `Read request rows`. |
| **Operation** | A unit of work with one operation contract and one executor reference. Each shared or application operation has its own folder. | The `parse-log` operation reads a log and extracts request records. |
| **Operation ID** | The identifier (`id`) of an operation in a catalog. | Use `parse-log` to refer to the log parsing operation. |
| **Operation contract** | The schemas for the inputs, outputs, hyperparameters, and derived parameters of an operation, plus its timeout and retry rule. | The parser accepts one log file and returns references to two files of request records. |
| **Executor** | Code that performs work for an operation. Several operations can use the same executor. | The preview and report operations use the same TypeScript renderer with different templates. |
| **Executor ID** | The identifier (`id`) of an executor. | The catalog uses `python-parser` to identify the Python parser executor. |
| **Catalog** | The operation and executor definitions available to a workflow. | List the catalog before you add a step to a workflow. |
| **Shared catalog** | The reusable operations in `operations/` and executors in `executors/` available to all workflows. | A workflow without an application can only use operations from the shared catalog. |
| **Combined catalog** | The shared catalog merged with the operations of a workflow's declared application. | `catalog --application log-analysis` lists the combined catalog for `log-analysis`. |
| **Manifest** | A YAML file that describes an operation (`operation.yaml`) or an executor (`executor.yaml`). Use **operation manifest** or **executor manifest** when the distinction matters. | An operation manifest declares which inputs the parser accepts. |

## Workflow preparation and data

| Term | Meaning | Example |
|---|---|---|
| **Workflow template** | Workflow YAML (`kind: template`) that defines steps and transitions and can leave hyperparameters or derived parameters open for resolution. | The log report template asks for a line limit. |
| **Resolved workflow** | Workflow YAML (`kind: resolved`) with all hyperparameters and required derived parameters set. It can still use data links for run data. | The resolved workflow sets `limit` to `1000`. Each run supplies its own log file. |
| **Hyperparameter** | A schema-typed configuration value that the developer or operator supplies before a run. | Set the `limit` hyperparameter to `1000`. |
| **Hyperparameter override** | A hyperparameter value supplied during resolution (`--values` or **Override hyperparameters for step**) to replace a template value. | Override `limit` to `1500` when you resolve the template. |
| **Derived parameter** | A parameter value that a resolver supplies during resolution. | `derivedParameters.program` points to the saved Python program file. |
| **Preparation context** | Data supplied during resolution (`--context` or **Preparation context**) for resolvers to generate derived parameters. | Pass a sample log snippet in the preparation context so the resolver generates a parser. |
| **Resolution** | The process that applies hyperparameters, hyperparameter overrides, and preparation context to produce a resolved workflow. | Resolve the template and save `resolved.yaml`. |
| **Resolver** | A function or model call that supplies derived parameters during resolution. | The resolver generates a Python parser from a sample log and saves the program file. |
| **Program verifier** | A checker declared in an executor manifest (`programVerifier`) that validates a generated Python program before resolution saves it. | The verifier rejects an unapproved module import in a generated parser. |
| **Workflow input** | Data that an operator or another system supplies when it starts a run. | Start a run with `{"file": "normal.log"}`. |
| **Input** | Data that a step execution receives when it starts. | The metrics step receives a file of parsed request records. |
| **Output** | Data that a step execution produces. The runner checks and records it. | The metrics step returns the number of errors. |
| **File reference** | A value that a worker uses to find and read a file. | The parser returns a reference to the file of successful requests. |
| **Data link** | A binding in `inputs` that supplies a step input from a workflow input, a prior step input, a prior step output, a fan-out item, or a literal value. | The report step takes the error count from the metrics step output. |

## Workflow routes

| Term | Meaning | Example |
|---|---|---|
| **Workflow graph** | The workflow steps and the transitions between them. The graph can have branches and loops. | The first four steps run in sequence. Step five then selects a route. |
| **Directed acyclic graph (DAG)** | A workflow graph whose transitions always move forward in a valid step order. | Parsing feeds two metrics steps. A report waits for both. Every transition moves toward the report. |
| **Transition** | A workflow rule that routes work from one step to another. A transition can depend on an output value (`when` or `otherwise`). | If step five approves the report, go to step six. |
| **Back edge** | A transition that sends work back to a step already on that path. It creates a loop. | If the timestamp format needs to change, go from step five back to step two. |
| **Loop pass** | One pass through the steps in a loop. A back edge starts another pass within the same run. | In the second pass, step two tries a different timestamp format. |
| **Fan-out** | A transition rule (`each`) that starts one step execution for each item in an output array. | Step two returns two groups. Step three runs once for each group. |
| **Join** | A step rule (`join.required`) that waits for related results with the same `joinKey` before it starts the next step execution. | Step four waits for both metrics results with the same batch key before it builds one report. |

## Workflow execution

| Term | Meaning | Example |
|---|---|---|
| **Runner** | The program that validates workflows, starts runs, tracks progress, dispatches work, and handles recovery (`workflow-runner`, `workflow-runner-ai`, Node runner, Python runner). | The runner starts step three when it receives the required output from step two. |
| **Scheduler** | The background daemon mode (`serve`) of a runner that locks one state directory (`scheduler.lock`) and dispatches ready step executions. | Start the scheduler so queued runs execute in the background. |
| **Run** | One execution instance of a resolved workflow. Each run has its own workflow inputs, run state, and run ID. | Monday's log and Tuesday's log use the same resolved workflow in two separate runs. |
| **Step execution** | One instance of a workflow step for a set of inputs in a run. It can have more than one attempt. | The two groups from step two create two step executions of step three in the same run. |
| **Attempt** | One try to carry out a step execution. | A worker starts the metrics binary for one of the groups. |
| **Retry** | A new attempt for an interrupted step execution after an operator decision. | A worker stops during a run. The operator starts a retry for that step execution. |
| **Dispatch** | Send a worker request to a worker so it runs an executor with the step's inputs and parameters. | Dispatch the failed requests file to a worker that runs the metrics binary. |
| **Worker** | Code that runs an executor and returns a worker result. It can run locally or in another process. | One worker starts a Python script. Another runs a Node.js module. |
| **Result** | The record of how an attempt ended (`succeeded`, `failed`, `interrupted`, or `cancelled`), including outputs or error details. | The parser finishes and returns references to the two output files. |
| **Event** | A recorded fact about a change in a run (`run.accepted`, `step.ready`, `step.dispatched`, `step.succeeded`, and related events). | The runner records a `step.succeeded` event when a worker finishes. |
| **Event-driven execution** | Execution in which events prompt the runner to check which steps are ready. | When the parser result arrives, the runner queues a metrics execution for each group. |
| **Duplicate event** | A second delivery of an event or result that the runner recognizes and ignores without creating extra step executions. | Two deliveries of the same result still produce only one committed outcome. |
| **Concurrency** | Running more than one ready step execution at the same time. | Two copies of the metrics binary process different groups at the same time. |
| **Run state** | The saved record of a run's progress, step executions, joins, and events. | After a restart, the runner uses saved run state to recover active runs. |

## Authoring, editor, and integration

| Term | Meaning | Example |
|---|---|---|
| **Operator** | The person who edits workflows, reviews staged drafts or proposals, starts runs, or makes recovery decisions. | The operator starts a run for Monday's log. |
| **Assistant** | The AI authoring integration that inspects a workflow and stages proposals in the editor or staged drafts in dsh chat. | Open the Assistant in the editor to stage a sample proposal. |
| **Workspace** | The directory tree that holds workflow files and application folders (`applications/` by default in the editor, or a bound directory in dsh chat). Use **checkout** for a local copy of the repository. | The operator opens `log-analysis/workflows/log-report/template.yaml` from the workspace. |
| **Working draft** | The editor's editable workflow and layout state before the operator saves it to the workflow file. | Edit a step hyperparameter in the working draft, then select **Save**. |
| **Staged draft** | A proposed workflow, operation, or executor file staged in dsh chat or CLI for operator acceptance with `accept-draft`. | `workflow_stage` creates a staged draft with a draft ID and digest. |
| **Proposal** | An edit set staged by the Assistant in the workflow editor for operator review (**Accept into draft** or **Dismiss**). | Review the diff in **Assistant review** and accept the proposal into the working draft. |
| **Semantic revision** | A digest (`revision`) of the workflow content excluding `layout`. Changing step positions or step names keeps the semantic revision unchanged. | Moving a step on the canvas keeps the same semantic revision. |
| **Version** | The concurrency token (`version`) that the editor checks when saving a working draft to prevent conflicting writes. | Reload the workflow if another change updated its version. |
| **Workspace revision** | A digest of the workspace state used to create a staged draft in dsh chat. The system checks it before accepting the draft. | If a file changed after staging, the runner rejects the stale staged draft. |
| **Acceptance receipt** | A saved record that confirms which staged draft the operator accepted and which file the system saved. | A receipt records the exact workflow file saved by `accept-draft`. |
| **Layout** | The optional top-level `layout` mapping in a workflow file that stores step coordinates and step names for the editor. Runners ignore it. | Dragging a node updates `layout` without changing execution behavior. |
| **Host** | The runtime that supplies services, storage, and process integration (such as `dsh` or the standalone Python host). | `dsh` and the Python host run the same workflow contracts. |
| **Adapter** | Code that connects two interfaces. | The Cordis adapter connects the runner core to Cordis events. |
| **Plugin** | An extension that a host loads. | A Cordis plugin registers runner commands in `dsh`. |

## dsh and releases

| Term | Meaning | Example |
|---|---|---|
| **DeepSeek Harness** | The framework that provides the launcher, Web interface, and profiles. Use **dsh** in lowercase as its short name. | An operator opens the `dsh` Web interface to author a workflow. |
| **Model** | The AI system that generates a response or derived parameter. | Claude Sonnet can propose workflow YAML or generate a Python parser. |
| **Model provider** | The service that supplies access to a model. | Amazon Bedrock gives `dsh` access to Claude Sonnet. |
| **Package** | A versioned unit of code that can be installed. | An application installs a `dsh` package. |
| **Bundle** | A package that supplies a `dsh` configuration patch. | An authoring bundle adds workflow tools to `dsh`. |
| **Profile** | A named `dsh` configuration that selects bundles and their settings. | The `workflow-author` profile starts the authoring Web interface. |
| **Release candidate** | A specific set of packages ready for checks before release. | The team tests a candidate set with a sample workflow. |
| **Release pin** | A record of the exact set of packages that an application uses (`harness.lock.json`). | The application uses its release pin to install the same set again. |

## Example in context

An operator starts a **run** for Monday's log. Step two parses the log and returns two groups in an output array. The **fan-out** starts two **step executions** of step three. Both use the metrics binary. The **join** waits for both results with the same batch key before step four builds the report.

If step five asks for another pass, the **back edge** sends work to step two in the same run. A scheduler stop can interrupt a step execution and cause a **retry** on a new **attempt**. The run ends when step six saves the final report.

## Historical v1 data

Commit `e4b10bd` holds the historical v1 schema. In v1 YAML and events, `fromOperation` and `operationId` contain a **step ID**, and steps name an executor directly instead of an operation.
