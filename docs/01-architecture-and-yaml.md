# Architecture and YAML

`sam-flows` defines, resolves, and runs workflows across `dsh`, the standalone Python host, and the workflow editor. All hosts share the same v2 JSON Schemas in `schemas/v2/`, the same operation catalog, and the same worker contract. See the [terminology guide](TERMINOLOGY.md).

## Components

| Component | Responsibility |
|---|---|
| Contracts | Publish `workflow`, `operation`, `executor`, `request`, `result`, and `event` JSON Schemas in `schemas/v2/`. |
| Catalog | Load shared operations from `operations/`, shared executors from `executors/`, and application operations from `applications/<app>/operations/`. |
| Workflow definition | Validate YAML 1.2 documents, verify data links and joins, and resolve templates into resolved workflows. |
| Runner engine | Admit resolved workflows, schedule ready step executions, handle fan-out and joins, and recover interrupted runs. |
| Worker | Copy or pin executor files, verify generated programs, start the runtime process (`node`, `python`, or `native`), and return a worker result. |
| Authoring and editor | Validate and stage drafts in `dsh` chat, or edit working drafts and review Assistant proposals in the workflow editor. |

## Catalog and applications

An application is a collection of workflows used for a common purpose under `applications/<app>/`. A workflow can declare `application: <app>` to access that application's operations together with the shared catalog as a combined catalog. An operation ID must be unique in the combined catalog.

Each operation lives in its own folder with `operation.yaml` and optional assets. Each operation manifest declares one `executor` ID, JSON Schemas for `inputs`, `outputs`, `hyperparameters`, and `derivedParameters`, `timeoutMs`, and `retrySafe`. Each executor lives in its own folder under `executors/` with `executor.yaml`, its entry script or binary, and its tests. Several operations can reference the same executor.

## YAML contract

A v2 workflow file uses YAML 1.2 (or JSON, which is valid YAML 1.2) and sets `schemaVersion: 2`. Reject duplicate mapping keys, anchors, aliases, custom tags, and v1 YAML documents.

| Key | Purpose |
|---|---|
| `schemaVersion` | Must equal `2`. |
| `kind` | Set `template` for a workflow template or `resolved` for a resolved workflow. |
| `id` | Workflow identifier. |
| `application` | Optional application ID for combined catalog resolution. |
| `info` | Optional `description` and `tags` metadata. |
| `entry` | Step ID of the first workflow step. |
| `inputs` | JSON Schema object for workflow inputs supplied when a run starts. |
| `hyperparameters.limits` | Optional execution limits (`run` and per-operation `operations`). Use `-1` to disable a limit. |
| `workflow` | List of workflow steps. Each step names `id`, `operation`, and optional `hyperparameters`, `derivedParameters`, `inputs`, `transitions`, and `join`. |
| `layout` | Optional editor coordinates and step names (`layout.<stepId>.label`). Runners ignore `layout`. |

### Template example

```yaml
schemaVersion: 2
kind: template
id: log-preview
info:
  description: Sample a log and render a preview.
  tags: [log-analysis]
entry: sample
inputs:
  type: object
  properties:
    lines:
      type: array
  required: [lines]
  additionalProperties: false
workflow:
  - id: sample
    operation: sample-log
    hyperparameters:
      limit: 2
    inputs:
      lines:
        workflowInput: /lines
    transitions:
      - to: preview
        inputs:
          lines:
            output: /lines
  - id: preview
    operation: format-preview
    hyperparameters:
      title: Log preview
    inputs: {}
```

### Data links and transitions

A step uses `inputs` (for the `entry` step) or `transitions[].inputs` (for routed steps) to supply each named input. Each data link uses one binding key:

- `value`: a literal JSON value.
- `workflowInput`: a JSON Pointer into the run's workflow inputs.
- `input`: a JSON Pointer into the current step execution's inputs.
- `output`: a JSON Pointer into the current step execution's outputs.
- `item`: a JSON Pointer into the current array item during a fan-out.

A transition can use `when: {pointer, equals}` to match an output value, or `otherwise: true` when no other transition matches. A transition can set `each` to a JSON Pointer for an output array to start one step execution per item. A step with `join.required` waits until incoming transitions with the same `joinKey` supply all required input names. Transitions can form branches and back edges for loop passes.

## Validation and resolution

1. Parse the workflow template with strict YAML 1.2 rules and validate it against `schemas/v2/workflow.schema.json`.
2. Load the shared catalog or combined catalog and validate every operation manifest and executor manifest.
3. Apply template hyperparameters, optional hyperparameter overrides (`--values`), and optional preparation context (`--context`).
4. Run any declared resolvers for `derivedParameters` (such as `generatePython` or `generateText`), run any `programVerifier`, and save generated files beside the resolved workflow.
5. Validate final `hyperparameters` and `derivedParameters` against each operation contract and write the resolved workflow with `kind: resolved`.

Only a resolved workflow can start a run. Changing a hyperparameter or generated program requires a new resolution.

## Related documents

- [Events and execution](02-events-and-execution.md)
- [Authoring and delivery](03-authoring-and-delivery.md)
- [Workflow editor guide](workflow-editor.md)
