# Sam-flows workflow editor

Use Linux, Node 24.9 or later, Python 3.12 or later, a C compiler, and `flock`. From the Sam-flows directory, set up and start the editor.

```sh
scripts/setup-all.sh
scripts/serve-all.sh start
```

Open `http://127.0.0.1:5174`. The editor opens the Log report template when it is available. Add `--browser` to setup to install Playwright Chromium. Add `--python-host` to install the standalone Python host in `.workflow-state/python`.

## Manage local services

```sh
scripts/serve-all.sh status
scripts/serve-all.sh restart
scripts/serve-all.sh stop
```

- Edit `config/serve-all.toml` for service selection, a port range, or fixed ports in `[ports]`. Use `config/services.json` for each listener, workspace, and state directory. Paths in each file are relative to that file. Command options override TOML, then JSON. Specify another launcher with `--launcher-config`. Use that same file for `status`, `restart`, and `stop`.
- Run `scripts/serve-all.sh start --dry-run` to check the planned ports. Run `scripts/serve-all.sh restart --editor-port 5180` to use a different editor port. The launcher prints the live URL and a directory with the resolved configuration and logs. The services listen on loopback.
- The editor starts its own scheduler. To also start the DSH authoring chat, set `ai_assistant.dsh_product` in the JSON file and use `scripts/serve-all.sh start --services editor,assistant`. Use a [prepared Sam-flows product](../README.md#use-dsh-web-and-model-access) with the authoring profile installed. This service uses its own workspace.

To start the editor in the foreground after setup, run `npm run editor`. For that command, use `WORKFLOW_EDITOR_WORKSPACE`, `WORKFLOW_EDITOR_STATE`, and `WORKFLOW_EDITOR_PORT` to override the defaults. Press Ctrl+C to stop it.

## Edit and run

- Use **File → New workflow** to enter a filename, save location, and optional application. Use **File → Open workflow** to browse workspace folders or search workflows by path. The header shows the active filename, and the status strip shows the draft state, workflow kind, and declared application.
- Use **Add step** to choose an operation from the global or application catalog. Drag steps to position them. Use **Arrange** for automatic placement and **Fit view** to center the graph. Use **Options → Rename step** in the right panel to change a step name.
- Keep the workflow graph visible on the left while switching tabs in the right panel: **Workflow**, **Catalog**, **Resolve & run**, and **Assistant review**. Use **Panels** or drag the panel divider to collapse, expand, or resize the right panel.
- On the **Workflow** tab, select a step to edit its parameters or select a transition to edit its condition, fan-out, join key, and input bindings.
- On the **Catalog** tab, browse the hierarchical **Global** (`operations/`) and **Applications** (`applications/<app>/operations/`) groups, filter by scope or runtime, inspect schemas, and add operations to the workflow.
- Drag an output handle to another step to add a transition. Drag it to empty space to choose a new operation there. Right-click the canvas, a step, or a transition for its actions. Use Shift+F10 for the keyboard menu. Use the inspector action menu when you work without a pointer.
- **Save** writes the current draft to workflow YAML. The top-level `layout` mapping stores step coordinates and names. The Node and Python orchestrators exclude this section from execution. Changing or deleting it keeps the semantic revision. Use **File → YAML preview** to inspect the workflow IDs and settings that the runner reads.
- On the **Resolve & run** tab, resolve a saved template by choosing a step and supplying hyperparameter overrides and preparation context. The editor opens the resolved YAML after resolution. Keep any generated program files beside that YAML.
- To run the resolved workflow, enter the workflow inputs and select **Run workflow**. For the Log report fixtures, use `{"file":"normal.log"}` or `{"file":"alternate.log"}`. Select a step execution to focus that step on the graph and view its outputs.
- Use the header theme toggle or **Edit → Preferences…** (`Ctrl/⌘+,`) to switch between **Clean (Light)**, **Obsidian (Dark)**, and **System** appearance profiles.

For model-backed resolution or execution, set `workflow_editor.dsh_product` in the service JSON file or set `WORKFLOW_EDITOR_DSH_PRODUCT`. Use a prepared Sam-flows product with the installed dsh packages and a built runner profile. Supply the provider settings from the [Bedrock tutorial](tutorial-bedrock-workflow.md) in the launcher environment. The backend uses the product's `workflow-runner-ai` profile and the same run state as the editor.

## Assistant interface

The API starts at `/api/workflow-editor/v1`. Discover supported Assistant actions with `GET /assistant/integration-metadata`. Read the current edit schema and its digest with `GET /assistant/operation-schema`.

The workflow key is the workspace-relative YAML path. Encode it as one URL path segment. The local **Open Assistant** action uses `POST /workflows/{workflowKey}/assistant` to get a workflow-scoped credential. Use it as a bearer credential on `/assistant/workflows/{workflowKey}/…` actions. A new grant for the same key replaces the previous one. Grants expire when the service restarts.

- `GET /context` returns the bound workflow, its semantic revision, and the operation catalog.
- `POST /preview` takes `baseRevision`, the edit schema `digest`, and `edits`. It returns the affected steps and workflow settings with diagnostics.
- `POST /proposals` takes the same fields and a caller-generated UUID as `proposalId`. Resending the same request returns the same proposal.
- `GET /proposals/{proposalId}` returns its status and preview when current.

The bundled Assistant stub uses these calls to stage a sample edit. Review the result in **Assistant review** and select **Accept into draft** to apply it. Save the draft separately to write the workflow file. Refresh the proposal if the workflow changes during review.

## Verify

Run `npm test` for the unit and HTTP tests and `npm run test:conformance` for cross-host checks. For browser tests, run `scripts/setup-all.sh --browser`, then `npm run test:editor`.
