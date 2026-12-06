# Authoring and delivery

`sam-flows` supports two authoring paths: interactive `dsh` Web chat (`workflow-author`) and the standalone workflow editor. Both paths produce valid v2 workflow YAML that runs on the `dsh` runner (`workflow-runner`, `workflow-runner-ai`) or the standalone Python runner. See [Architecture and YAML](01-architecture-and-yaml.md) and [Events and execution](02-events-and-execution.md).

## dsh profile setup

- Install dependencies from the release pin in `harness.lock.json`, or build a local `dsh` consumer installation from `ankdesh-dsh-sync` (`scripts/pack-fork.mjs` and `scripts/verify-archives.mjs`).
- Verify `workflow-author`, `workflow-runner`, and `workflow-runner-ai` start cleanly before use.
- Set `WORKFLOW_MODEL_PROVIDER`, `WORKFLOW_MODEL_NAME`, and provider credentials when a resolver or executor uses a model.

## Chat authoring to acceptance receipt

1. Start `node scripts/launch.mjs workflow-author --host 127.0.0.1 --no-open`. The profile binds the conversation to a workspace.
2. The Assistant uses typed tools to list operations and executors, validate YAML, stage workflow, operation, or executor drafts (`workflow_stage`, `workflow_stage_operation`, `workflow_stage_executor`), and read draft status.
3. Each staged draft returns a draft ID, content digest, workspace revision, and diagnostics. Revise the draft until diagnostics are clear.
4. Accept the exact staged draft with `workflow-runner accept-draft DRAFT_ID --digest DIGEST --revision REVISION`. The command verifies the workspace revision and writes an acceptance receipt with the saved file path.

## Workflow editor authoring

The standalone workflow editor provides a visual graph canvas, hierarchical catalog browser (**Shared** and **Applications**), **Workflow configuration** editor, **Resolve & run** tab, and **Assistant review** tab.

- Edits update a working draft and increment its `version` token.
- Selecting **Save** writes the workflow YAML and optional `layout` mapping to the workflow file.
- An Assistant calls `/api/workflow-editor/v1/assistant/...` with a workflow-scoped bearer token to inspect context, preview edits, and stage proposals against a semantic revision (`baseRevision`).
- The operator reviews diffs in **Assistant review** and selects **Accept into draft** or **Dismiss**.

See the [workflow editor guide](workflow-editor.md) for setup and API details.

## Runner commands

| Command | Purpose |
|---|---|
| `catalog` | List shared operations and executors, or pass `--application <app>` for the combined catalog. |
| `validate` | Check a workflow file against its kind (`template` or `resolved`) and the catalog. |
| `resolve` | Apply `--values` and `--context`, call resolvers, verify generated programs, and write a resolved workflow. |
| `run` | Admit a resolved workflow and run it to completion, or pass `--queue` when a scheduler is active. |
| `serve` | Start the runner in scheduler mode for one `WORKFLOW_STATE` directory. |
| `status`, `events` | Inspect run state, step executions, attempts, and run events. |
| `resume`, `retry` | Continue queued runs or start a new attempt for a `retrySafe` interrupted step execution. |
| `cancel`, `abandon` | Request run cancellation or close an interrupted run. |
| `accept-draft` | Save a reviewed staged draft in the bound workspace and record an acceptance receipt. |
