# sam-flows workflow editor

Use Linux, Node 24.9 or newer, Python 3.12 or newer, a C compiler, and `flock`. From the `sam-flows` checkout, set up and start the workflow editor.

```sh
scripts/setup-all.sh
scripts/serve-all.sh start
```

Open `http://127.0.0.1:5174`. The editor opens the `log-report` workflow template when it is available. Add `--browser` to `setup-all.sh` to install Playwright Chromium. Add `--python-host` to install the standalone Python host in `.workflow-state/python`.

## Manage local services

```sh
scripts/serve-all.sh status
scripts/serve-all.sh restart
scripts/serve-all.sh stop
```

- Edit `config/serve-all.toml` to select services, a port range, or fixed ports in `[ports]`. Edit `config/services.json` to set each listener, workspace, and state directory. Paths in each file are relative to that file. Command options override TOML, and TOML overrides JSON. Pass another launcher file with `--launcher-config`. Use that same file for `status`, `restart`, and `stop`.
- Run `scripts/serve-all.sh start --dry-run` to preview the planned ports. Run `scripts/serve-all.sh restart --editor-port 5180` to use a different editor port. The launcher prints the live URL and a directory with the resolved configuration and logs. The services listen on loopback.
- The editor starts its own scheduler. To also start the `dsh` authoring chat, set `ai_assistant.dsh_product` in `config/services.json`. Then run `scripts/serve-all.sh start --services editor,assistant`. Use a [prepared sam-flows product](../README.md#use-dsh-web-and-model-access) with the `workflow-author` profile installed. That service uses its own workspace.

To run the editor in the foreground after setup, run `npm run editor`. Set `WORKFLOW_EDITOR_WORKSPACE`, `WORKFLOW_EDITOR_STATE`, and `WORKFLOW_EDITOR_PORT` to override the defaults. Press Ctrl+C to stop it.

## Edit and run

- Select **File → New workflow** to enter a filename, save location, and optional application. Select **File → Open workflow** to browse workspace folders or search workflow files by path. The header shows the active filename. The status strip shows the working draft state, workflow kind, and declared application.
- Select **Add step** to choose an operation from the shared catalog or an application catalog. Drag steps to position them on the canvas. Select **Arrange** for automatic layout and **Fit view** to center the workflow graph. Select **Options → Rename step** in the right panel to change a step name.
- Keep the workflow graph visible on the left while you switch tabs in the right panel: **Workflow**, **Catalog**, **Resolve & run**, and **Assistant review**. Select **Panels** or drag the panel divider to collapse, expand, or resize the right panel.
- On the **Workflow** tab, select a step to edit its **Hyperparameters**, **Inputs**, and **Outputs**. Select a transition to edit its condition, fan-out, join key, and data links. Deselect steps and transitions to edit **Workflow configuration**.
- Click a step on the canvas to open a short popup attached to that step. Edit hyperparameters directly or review executor, input, and output metadata. Select **Inspect details** to open the Three-Pane Details modal.
- Double-click a step on the canvas, press `Enter` on a focused step, or select **Inspect step details** in the step menu to open the Three-Pane Details modal.
- Use the left pane (**Inputs & upstream**) to review the input contract, edit entry bindings, edit incoming transitions and data links, configure **join** rules, and view latest execution inputs.
- Use the center pane (**Step configuration**, **Operation manifest & assets**, and **Executor & source**) to rename the step, edit hyperparameters, derived parameters, and per-operation execution limits, or inspect the read-only operation manifest, operation files, executor source files, and resolved Python programs.
- Use the right pane (**Outputs & downstream**) to copy output JSON Pointers, edit or add outgoing transitions, navigate to connected steps, and inspect live **step executions**, outputs, and events.
- Step cards show runtime and step name in the main body, secondary metadata (`Limit`, `each`, entry, or join) in the footer strip, and live runner status (`Queued`, `Running…`, `Success`, `Failed`) in the card header.
- On the **Catalog** tab, browse the **Shared (`operations/`)** and **Applications (`applications/*/operations/`)** groups. Filter by scope or runtime, inspect operation contracts, and add operations to the workflow.
- Drag an output handle to another step to add a transition. Drag it to empty space on the canvas to add a connected step. Click a transition pill or line to inspect its bindings, or hover over a transition to insert a step (`+`) or delete the transition. Right-click the canvas, a step, or a transition to open its context menu. Press Shift+F10 for the keyboard menu. Use the inspector **Options** menu when you work without a pointer.
- Select **Save** to write the working draft to the workflow file. The top-level `layout` mapping stores step coordinates and step names. Runners ignore `layout`. Changing or deleting `layout` keeps the semantic revision unchanged. Select **File → YAML preview** to inspect the workflow YAML.
- Use the floating execution bar at the bottom-center of the canvas or the **Resolve & run** tab to start resolution or a run while staying on the **Workflow** tab. On a workflow template, select **Options** for hyperparameter overrides and preparation context, then select **Resolve**. When valid changes exist in the working draft, the floating bar saves them automatically before resolution or execution.
- On a resolved workflow, select **Inputs** (or select **Run workflow** directly when required workflow inputs are missing) to enter workflow inputs such as `{"file":"normal.log"}` or `{"file":"alternate.log"}`. Select **Progress** or **Outputs** on the floating bar, or select a step execution under **Step executions** in **Resolve & run**, to focus that step on the graph and view its outputs.
- Use the header theme toggle or **Edit → Preferences…** (`Ctrl/⌘+,`) to switch between **Clean (Light)**, **Obsidian (Dark)**, and **System** themes.

For model-backed resolution or execution, set `workflow_editor.dsh_product` in `config/services.json` or set `WORKFLOW_EDITOR_DSH_PRODUCT`. Point it to a prepared `sam-flows` product with installed `dsh` packages and a built runner profile. Supply the model provider settings from the [Bedrock tutorial](tutorial-bedrock-workflow.md) in the launcher environment. The backend uses the product's `workflow-runner-ai` profile and shares the run state directory with the editor.

## Assistant interface

The editor HTTP API starts at `/api/workflow-editor/v1`. Discover supported Assistant actions with `GET /assistant/integration-metadata`. Read the current graph edit schema and its digest with `GET /assistant/operation-schema`.

The workflow key is the workspace-relative YAML path. Encode it as one URL path segment. Selecting **Open Assistant** calls `POST /workflows/{workflowKey}/assistant` to issue a workflow-scoped bearer token. Send that token on `/assistant/workflows/{workflowKey}/…` requests. A new grant for the same workflow key replaces the previous token. Grants expire when the editor server restarts.

- `GET /context` returns the bound workflow, its semantic revision, and the combined catalog.
- `POST /preview` takes `baseRevision`, the edit schema `digest`, and `edits`. It returns the changed steps, changed workflow configuration, and diagnostics.
- `POST /proposals` takes the same fields plus a caller-generated UUID as `proposalId`. Resending the same request returns the same proposal.
- `GET /proposals/{proposalId}` returns the proposal status and preview when the proposal matches the current semantic revision.

The bundled Assistant stub uses these endpoints to stage a sample proposal. Review the diff in **Assistant review** and select **Accept into draft** to apply it to the working draft. Save the working draft separately to write the workflow file. Refresh or regenerate the proposal if the working draft changes during review.

## Verify

Run `npm test` for unit and HTTP tests. Run `npm run test:conformance` for cross-host checks. For browser tests, run `scripts/setup-all.sh --browser`, then run `npm run test:editor`.
