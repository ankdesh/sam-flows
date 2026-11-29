# sam-flows terminology

Use these terms in requests, plans, and explanations about the planned system. Follow the [project constitution](../AGENTS.md) when you need to change a term or its meaning. See [existing v1 names](#existing-v1-names) when you read current YAML files or events.

Resolve the workflow template and save the resolved YAML. To start a run, give the orchestrator the resolved workflow and the input data.

## Workflow definitions

| Term | Meaning | Example |
|---|---|---|
| **Application** | A product or use case that has its own workflows. It can use shared operations and own application operations. | A log analysis application has a workflow for daily reports. |
| **Workflow** | A set of steps and rules that define how work moves between them. Each saved workflow uses one YAML form, either a template or a resolved workflow. | Parse a log, calculate metrics, and save a report. |
| **Workflow file** | The YAML file that holds the workflow. The editor identifies it by its path within the workspace. | Two application folders can each have a `template.yaml` file. |
| **Workflow step** | A named entry in a workflow. It names one operation. The same operation can appear in more than one step. | The `parse` step uses the `parse-log` operation. |
| **Step name** | The readable name shown in the editor. The editor stores it in the layout. | Rename Parse log to Read request rows. |
| **Operation** | A unit of work with one contract and one executor reference. Each shared or application operation has its own folder. | The `parse-log` operation reads a log and extracts request records. |
| **Operation contract** | The definition of the inputs, settings, and outputs of an operation. | The parser accepts one log file and returns references to two files of request records. |
| **Executor** | Code that performs work for an operation. Several operations can use the same executor. | The preview and report operations use the same TypeScript renderer with different templates. |
| **Catalog** | The operation definitions available to a workflow. A workflow can use the shared catalog and the operations of its declared application. | The `parse-log` entry identifies the Python script. To replace the script, update that entry. |
| **Manifest** | A file or record that describes an operation or an executor. Use **operation manifest** or **executor manifest** when the distinction matters. | An operation manifest declares which input the parser accepts. |
| **Operation ID** | The identifier of an operation in the catalog. | Use `parse-log` to refer to the log parsing operation. |
| **Executor ID** | The identifier of an executor. | The catalog uses `parse-log-python` to identify the parser script. |
| **Step ID** | The internal identifier that YAML and the orchestrator use to refer to a step. | The workflow uses `parse` to refer to its parsing step. |

## Workflow preparation and data

| Term | Meaning | Example |
|---|---|---|
| **Workflow template** | YAML that defines the steps and routes. It can name settings that need values during resolution. | The log workflow template asks for a line limit. |
| **Resolved workflow** | YAML with all hyperparameters and required derived parameters set. It can still refer to data that a run will receive or produce. | The resolved workflow sets the line limit to 1,000. Each run supplies its own log file. |
| **Hyperparameter** | A setting that the developer or operator supplies before a run. | Set the line limit to 1,000 for each file. |
| **Derived parameter** | A value that the resolver supplies before a run. | A parser program parameter points to the saved Python program. |
| **Input** | Data that a step execution receives. | The metrics step receives a file of parsed request records. |
| **Workflow input** | Data that an operator or another system supplies when it starts a run. | Start a run with the log file for Monday. |
| **Output** | Data that a step execution produces. The orchestrator checks and records it. | The metrics step returns the number of errors. |
| **File reference** | A value that a worker uses to find and read a file. | The parser returns a reference to the file of successful requests. |
| **Data link** | A reference that supplies a step input from another step's output. | The report step takes the error count from the metrics step. |
| **Resolution** | The process that uses supplied hyperparameters and fills in derived parameters to produce a resolved workflow. | Enter the line limit and save the resolved YAML. |
| **Resolver** | A function that supplies derived parameters during resolution. | The resolver generates a Python parser from a sample log and saves the program. |

## Workflow routes

| Term | Meaning | Example |
|---|---|---|
| **Workflow graph** | The steps and the routes between them. The graph can have branches and loops. | The first four steps run in sequence. Step five then selects a route. |
| **Directed acyclic graph (DAG)** | A graph whose transitions always move forward in a valid step order. | Parsing feeds two metrics steps. A report waits for both. Every transition moves toward the report. |
| **Transition** | A workflow rule that routes work from one step to another. A transition can depend on a result. | If step five approves the report, go to step six. |
| **Back edge** | A transition that sends work back to a step already on that path. It creates a loop. | If the timestamp format needs to change, go from step five back to step two. |
| **Loop pass** | One time through the steps in a loop. A back edge starts another pass within the same run. | In the second pass, step two tries a different timestamp format. |
| **Fan-out** | A workflow rule that starts several step executions from one result. | Step two returns two files. Step three runs once for each file. |
| **Join** | A workflow rule that waits for the related results it needs before it starts the next step. A declared data key selects the related results within a run. | Step four waits for both results from step three before it builds one report. |

## Workflow execution

| Term | Meaning | Example |
|---|---|---|
| **Orchestrator** | The program that owns routing, progress, and recovery for a run. It uses events and the workflow rules to decide when steps are ready. One orchestrator can manage many runs. Each run has one responsible orchestrator. | The orchestrator starts step three when it receives the required output from step two. |
| **Run** | One use of a resolved workflow. Each run has its own input data, progress, and run ID. | Monday's log and Tuesday's log use the same resolved workflow in two separate runs. |
| **Step execution** | One instance of a workflow step for a set of inputs in a run. It can have more than one attempt. | The two files from step two create two executions of step three in the same run. |
| **Attempt** | One try to carry out a step execution. | A worker starts the metrics binary for one of the files. |
| **Retry** | A new attempt for the same step execution after a problem. | A worker loses access to a file. The orchestrator tries that execution again. |
| **Dispatch** | Send a worker a request to run an executor with the step's inputs and settings. | Send the file of failed requests to a worker that can run the metrics binary. |
| **Worker** | Code that runs an executor and reports the result. It can run with the orchestrator or on another machine. | One worker starts a Python script. Another calls a TypeScript function. |
| **Result** | The record of how an attempt ended. It includes the output or error details when available. | The parser finishes and returns references to the two output files. |
| **Event** | A record that tells the system about a change in a run. The orchestrator can use it to route work. | A worker sends an event when the metrics binary finishes. |
| **Event-driven execution** | A way to run a workflow in which events prompt the orchestrator to check what work is ready. | When the parser result arrives, the orchestrator starts a metrics execution for each file. |
| **Duplicate event** | A second delivery of the same event. The orchestrator recognizes that it already handled the event. | Two deliveries of the parser event still produce only two metrics executions. |
| **Concurrency** | The ability to run more than one step execution at the same time. The orchestrator can limit how many executions run at once. | Two copies of the metrics binary process different files at the same time. |
| **Run state** | The saved record of a run's progress. It tracks work that is ready, active, or finished. | After a restart, the orchestrator uses saved progress to continue the run. |

## Authoring and integration

| Term | Meaning | Example |
|---|---|---|
| **Operator** | The person who reviews drafts, starts runs, or makes recovery decisions. | The operator starts a run for Monday's log. |
| **Adapter** | Code that connects two interfaces. | The Cordis adapter connects the workflow core to Cordis events. |
| **Host** | The runtime that supplies services and loads integration code. | dsh hosts Cordis plugins. |
| **Plugin** | An extension that a host loads. | A Cordis plugin connects a TypeScript executor to dsh. |
| **Workspace** | The area that holds an application's drafts and accepted files. Use **checkout** for a local copy of the source repository. | The operator reviews a draft workflow in the log application's workspace. |
| **Draft** | A proposed file that an operator can review. A draft ID identifies the draft. A digest identifies its contents. | The AI assistant proposes a change to the log workflow YAML. |
| **Workspace revision** | A value that identifies the workspace state used to make a draft. The system checks it before it accepts the draft. | If the workflow changed after drafting, the system detects that the revision changed. |
| **Acceptance receipt** | A saved record that confirms which draft the operator accepted and which file the system saved. | A receipt records the exact log workflow YAML that the operator approved. |

## dsh and releases

| Term | Meaning | Example |
|---|---|---|
| **DeepSeek Harness** | The framework that provides the launcher, Web interface, and profiles. Use **dsh** as its short name. | An operator opens the dsh Web interface to review a workflow. |
| **Model** | The AI system that generates a response. | Claude Sonnet can propose workflow YAML. |
| **Model provider** | The service that supplies access to a model. | Amazon Bedrock gives dsh access to Claude Sonnet. |
| **Package** | A versioned unit of code that can be installed. | An application installs a dsh package. |
| **Bundle** | A package that supplies a dsh configuration patch. | An authoring bundle adds workflow tools to dsh. |
| **Profile** | A named dsh configuration that selects bundles and their settings. | The `workflow-author` profile starts the authoring Web interface. |
| **Release candidate** | A specific set of packages ready for checks before release. | The team tests a candidate set with a sample workflow. |
| **Release pin** | A record of the exact set of packages that an application uses. | The application uses its release pin to install the same set again. |

## Example in context

An operator starts a **run** for Monday's log. Step two parses the log and returns a file of successful requests and a file of failed requests. The **fan-out** starts two **step executions** of step three. Both use the metrics binary. The **join** waits for both results before step four builds the report.

If step five asks for another pass, the **back edge** sends work to step two in the same run. A worker error can cause a **retry** of one step execution within its current pass. The run ends when step six saves the final report. Tuesday's log can be in a separate run at the same time.

## Existing v1 names

Keep the spelling of v1 keys when you read or explain v1 files and events. In v1, the YAML key `fromOperation` refers to a **step ID**. The event field `operationId` also contains a **step ID**. The v1 workflow names the executor directly.
