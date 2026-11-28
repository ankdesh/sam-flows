# Architecture and YAML

Build a standalone product in `dsh-ankdesh/sam-flows/`. Use the current `saf-wfs` YAML as the starting point. Retain its ordered `workflow` list, `info` metadata, named executors, and references to earlier results. The new format defines how to resolve hyperparameters and how to pass data during a run.

The portable core owns resolution, execution order, and recovery. dsh-ankdesh provides the first host, Cordis executor plugins, and interactive AI authoring. A later workflow editor, Python host, and HTTP host will use the portable contracts.

## Components

| Component | Responsibility |
|---|---|
| Contracts | Publish versioned workflow, executor manifest, and event schemas as plain files. Other hosts can use these schemas directly. |
| Workflow core | Validate workflows, resolve hyperparameters, and advance runs in list order. Use injected catalog, resolver, execution transport, and run store interfaces. |
| dsh host | Boot named Cordis profiles, register executor plugins, expose operator commands, and bind authoring chat to a workspace. |
| Executor plugin | Implement one or more named, versioned executors. Each operation selects one exact executor. |
| Authoring service | Inspect the catalog, validate and stage drafts, and record the exact draft the operator accepts. |

Use TypeScript for v1. Keep the contracts and core independent of Cordis, model APIs, and storage implementations.

## YAML contract

| Current `saf-wfs` idea | V1 format |
|---|---|
| `info` and an ordered `workflow` list | Keep both keys in template and resolved YAML. `info` can contain a description and tags. The list defines execution order. |
| `executor` and `action` | Give each operation a stable `id`. Select its executor with `{id, version}`. For example, `stats` plus `get_sample` can map to a registered `stats.get_sample` executor. |
| `compile_params`, `args`, and `{{ name }}` | Declare typed workflow `hyperparameters`. Separate an operation’s hyperparameters from its input data. Use explicit template bindings to preserve numbers, booleans, lists, and objects. |
| `output_key` and `$result.field` | Use the producing operation’s `id` and a JSON Pointer in an input data link. The runner reads the value when it prepares the receiving operation. |
| Template and trace files | Use `schemaVersion: 1` and `kind: template` or `kind: resolved`. Both forms use the same root mapping. Every operation follows the kind declared by the document. |

### Template example

```yaml
schemaVersion: 1
kind: template
id: log-report
info:
  description: Preview a synthetic log and format a report.
  tags: [log-analysis]
hyperparameters:
  previewLimit: {type: integer, default: 2}
workflow:
  - id: sample
    executor: {id: text.sample, version: "1.0.0"}
    hyperparameters:
      limit: {workflowHyperparameter: previewLimit}
    inputs:
      lines: {value: ["INFO start", "WARN retry", "INFO ready"]}
  - id: report
    executor: {id: text.report, version: "1.0.0"}
    resolve: true
    hyperparameters: {}
    inputs:
      lines: {fromOperation: sample, pointer: /lines}
```

Template hyperparameter bindings use either `{value: ...}` or `{workflowHyperparameter: name}`. Input entries use either a literal binding `{value: ...}` or a data link `{fromOperation: id, pointer: /path}`. Only input entries can link to earlier outputs.

### Resolved form

The resolved document uses the same `id`, `info`, and ordered `workflow` list. Set `kind: resolved` and record `sourceTemplateDigest`. Omit the top-level hyperparameter declarations and all operation `resolve` flags. In the example, the sample operation has `hyperparameters: {limit: 2}`. The report operation has `hyperparameters: {title: "Log preview"}`. It retains its input link to `sample`. Both operations execute during the run, and the report receives the two lines returned by the sample.

## Validation and resolution

1. Parse the entire template and validate its structure, supplied values, data links, and exact executor contracts before calling a resolver.
2. Bind explicit hyperparameter values and declared defaults. Call each opted-in resolver in list order. A resolver can fill missing hyperparameters from the supplied context. It must preserve bound values. Its interface gives it access to preparation data only.
3. Validate all final hyperparameters and write the resolved YAML atomically. If any resolver or validation check fails, return diagnostics and leave the destination without a new artifact.
4. Accept only resolved YAML for execution. Hyperparameters are concrete values at admission. Changing one requires a new resolution. The runner prepares each operation’s data inputs when its earlier results are available.

Use a strict YAML 1.2 parser and JSON Schema validation. Reject duplicate mapping keys, custom tags, anchors, aliases, unknown fields, mixed forms, duplicate operation IDs, and input links to the same or a later operation. Treat strings in literal entries as data. Give diagnostic messages a document path.

Each executor manifest declares its exact ID and version, hyperparameter schema, input schema, output schema, optional resolver, timeout, and retry capability. Declare model use separately for the resolver and execution handler. Show these requirements to the operator. Validate materialized inputs before dispatch and outputs before they become available to later operations.

Use the existing `saf-wfs` files as design references and fixtures. See `example_project/workflows/test_workflow.yaml`, `example_project/traces/test_trace.yaml`, and `core/yaml_parser.mojo` in the saf-wfs checkout. Reject legacy documents with an actionable diagnostic. In particular, `phase: compile`, implicit substitutions, and trace overrides conflict with the new resolution contract. A converter is follow-on work. V1 supports sequential runs with bounded JSON data. Branches, loops, parallel execution, and large artifact transport are follow-on work.

## Related plan files

- [Events and execution](02-events-and-execution.md)
- [Authoring and delivery](03-authoring-and-delivery.md)
