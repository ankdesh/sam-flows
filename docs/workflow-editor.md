# Sam-flows workflow editor

Use Node 24.9 or later, Python, a C compiler, and `flock`. Install the project dependencies and build the editor.

```sh
npm ci
npm run build:editor
npm run editor
```

Open `http://127.0.0.1:5174`. The editor opens the Log report template when it is available. Set `WORKFLOW_EDITOR_WORKSPACE` to use a different workflow directory. The default is `applications`. Set `WORKFLOW_EDITOR_STATE` to change the draft, proposal, and run state directory. The default is `.workflow-state/editor`. Set `WORKFLOW_EDITOR_PORT` to change the local port. Close the editor with Ctrl+C.

## Edit and run

- Use **Add step** to choose an operation. Drag steps to position them. Use **Arrange** for automatic placement and **Fit view** to center the graph.
- Select a step to edit its parameters in the right inspector. Select a transition to edit its condition, fan-out, join key, and input bindings.
- Drag an output handle to another step to add a transition. Drag it to empty space to choose a new operation there. Right-click the canvas, a step, or a transition for its actions. Use Shift+F10 for the keyboard menu. Use the inspector action menu when you work without a pointer.
- **Save** writes the current draft to workflow YAML. The top-level `layout` mapping stores step coordinates. The Node and Python orchestrators exclude this section from execution. Changing or deleting it keeps the semantic revision.
- Use **Resolve & run** to resolve a saved template. Supply hyperparameter overrides and preparation context as JSON objects. The editor opens the resolved YAML after resolution. Keep any generated program files beside that YAML.
- To run the resolved workflow, enter the workflow inputs and select **Run workflow**. For the Log report fixtures, use `{"file":"normal.log"}` or `{"file":"alternate.log"}`. Select a step execution to see its outputs.

For model-backed resolution or execution, set `WORKFLOW_EDITOR_DSH_PRODUCT` to the directory of a prepared Sam-flows product with the installed dsh packages and a built runner profile. Use the provider settings from the [Bedrock tutorial](tutorial-bedrock-workflow.md). The backend uses the product's `workflow-runner-ai` profile and the same run state as the editor.

## Assistant interface

The API starts at `/api/workflow-editor/v1`. Discover supported Assistant actions with `GET /assistant/integration-metadata`. Read the current edit schema and its digest with `GET /assistant/operation-schema`.

The workflow key is the workspace-relative YAML path. Encode it as one URL path segment. The local **Open Assistant** action uses `POST /workflows/{workflowKey}/assistant` to get a workflow-scoped credential. Use it as a bearer credential on `/assistant/workflows/{workflowKey}/…` actions. A new grant for the same key replaces the previous one. Grants expire when the service restarts.

- `GET /context` returns the bound workflow, its semantic revision, and the operation catalog.
- `POST /preview` takes `baseRevision`, the edit schema `digest`, and `edits`. It returns the affected steps and workflow settings with diagnostics.
- `POST /proposals` takes the same fields and a caller-generated UUID as `proposalId`. Resending the same request returns the same proposal.
- `GET /proposals/{proposalId}` returns its status and preview when current.

The bundled Assistant stub uses these calls to stage a sample edit. Review the result in **Assistant review** and select **Accept into draft** to apply it. Save the draft separately to write the workflow file. Refresh the proposal if the workflow changes during review.

## Verify

Run `npm test` for the unit and HTTP tests and `npm run test:conformance` for cross-host checks. To run the browser tests, install Chromium with `npx playwright install chromium`, build the editor, then run `npm run test:editor`.
