# sam-flows

sam-flows runs workflows with dsh or standalone Python. An application owns its workflow files and specialized operations. Applications can also use the shared catalog. Each step names an operation. Each operation points to one executor. Several operations can share one executor.

See the [terminology guide](docs/TERMINOLOGY.md) and [directory diagram](docs/media/architecture/workflow-package-locations.png) ([Mermaid source](docs/media/architecture/workflow-package-locations.mmd)).

## Build and test

Use Linux, Node 24.9 or newer, Python 3.12 or newer, a C compiler, and `flock`. Python needs PyYAML and jsonschema. Install the `models` extra for native Bedrock and OpenAI access.

```sh
npm ci
npm test
python3 -m pip install -e './python[models]'
npm run test:conformance
```

## Run the log analysis application

Install the `log-analysis` Python extra and select that interpreter for the workers. Set `WORKFLOW_ROOT` when running outside this checkout.

```sh
python3 -m venv .workflow-state/log-python
.workflow-state/log-python/bin/pip install -e './python[log-analysis]'
export WORKFLOW_PYTHON="$PWD/.workflow-state/log-python/bin/python"
export WORKFLOW_ROOT="$PWD"
npm run build
app=applications/log-analysis/workflows
flow="$app/extract-log-values"
node scripts/workflow-v2.mjs run "$flow/resolved.yaml" --inputs "$flow/example.inputs.json"
PYTHONPATH=python python3 -m sam_flows run "$flow/resolved.yaml" --inputs "$flow/example.inputs.json"
```

Read the extraction answer from the `resultFile` in the extract step output. The application also includes stats, format detection, saved format replay, ranked templates, and parameter lookup.

For a new format or query, run the [preparation and replay steps](applications/log-analysis/README.md). To run the offline checks with the log executors, set `WORKFLOW_PYTHON` as shown above and run `npm test` and `npm run test:conformance`.

## Run the sample log report

Use the resolved YAML and one JSON file of workflow inputs. These commands use the same workflow, operation manifests, and executor files.

```sh
flow_dir=applications/log-analysis/workflows/log-report
node scripts/workflow-v2.mjs run "$flow_dir/resolved.yaml" --inputs "$flow_dir/normal.inputs.json"
PYTHONPATH=python python3 -m sam_flows run "$flow_dir/resolved.yaml" --inputs "$flow_dir/alternate.inputs.json"
```

The workflow parses the log, runs the metrics binary once per group, and joins the two results by batch key. The alternate fixture takes a back edge and parses the file again. The saved report path is in the output of the last step execution.

Use `serve` to process queued runs. Submit runs with `run --queue` while the scheduler is active. Use `status RUN` for the current state and `events RUN` for its history. Use `resume RUN` after a restart. To retry an interrupted execution that permits retry, use `retry RUN --execution ID --acknowledge`. Use `cancel RUN` to stop a run or `abandon RUN` to close an interrupted run.

Each host has its own default v2 state directory. Use `WORKFLOW_STATE` to select a directory for a host. Use one scheduler for that directory. Use `WORKFLOW_CATALOG` to point to another directory with `operations` and `executors`. Set `WORKFLOW_ROOT` to the shared checkout if you run an installed Python CLI outside the checkout.

## Define a workflow

Run `scripts/setup-all.sh` to install the locked npm dependencies and build the editor and executors. Run `scripts/serve-all.sh start` to start the editor and its scheduler. See the [workflow editor guide](docs/workflow-editor.md) for configuration and service commands.

A workflow can declare an application with `application: log-analysis`. The runner loads the application operations from `applications/log-analysis/operations` and adds them to the shared catalog. An operation ID must occur once in that combined catalog. A workflow without an application uses shared operations. Use `catalog --application log-analysis` to list the combined catalog.

Start with the example template. Resolve it with the dsh runner. Pass settings in a JSON object keyed by step ID with `--values`. Give model resolvers their preparation data with `--context`. Resolved YAML holds hyperparameter values and derived parameter values. It can refer to a saved program beside the YAML. Keep those files together when you move a resolved workflow.

A transition uses `to` and named `inputs`. A binding can supply a literal or a JSON Pointer into the workflow input, current step input, current output, or current fan-out item. A transition can use `when` to match an output value or `otherwise` to run when other transitions do not match. Use `each` to send every array item to a separate step execution. Use `joinKey` with a target step that declares `join.required`.

Set execution limits under `hyperparameters.limits`. Set `run` for the whole run and `operations` for operation overrides. Use `-1` to disable a limit. The defaults are 10,000 per run and 1,000 per operation. Retries use the execution that already exists.

## Use dsh Web and model access

For an approved shared release, install from private GitHub Packages with `npm ci` and run `npm run build`. Set up npm read access for the `@ankdesh` scope. The release pin in `harness.lock.json` identifies the tested dsh release. Keep the previous pin and lockfile to restore the previous installation.

For local development before adoption, build a verified dsh installation from the pinned fork archives:

```sh
release_dir="$PWD/.workflow-state/consumer"
mkdir -p "$release_dir"
node scripts/pack-fork.mjs ../ankdesh-dsh-sync "$release_dir/archives"
node scripts/verify-archives.mjs "$release_dir/archives" "$release_dir/product" ../ankdesh-dsh-sync
cd "$release_dir/product"
node scripts/smoke-dsh.mjs
```

Start Web chat with `node scripts/launch.mjs workflow-author --host 127.0.0.1 --no-open`. Ask it to list operations and stage a workflow, operation, or executor draft. Use the reported draft ID, digest, and revision with `workflow-runner accept-draft`. Use `workflow-runner-ai` for a command that needs a model. Both hosts read `WORKFLOW_MODEL_PROVIDER` and `WORKFLOW_MODEL_NAME`. Configure provider credentials in the host.

See the [Bedrock tutorial](docs/tutorial-bedrock-workflow.md) for a complete example.

## Open v1 data

Use the v1 checkout at commit `e4b10bd` to work with v1 YAML and saved runs. The v2 runner reports a version diagnostic for v1 YAML. The [v1 architecture](docs/01-architecture-and-yaml.md), [v1 event contract](docs/02-events-and-execution.md), and [v1 authoring plan](docs/03-authoring-and-delivery.md) describe that checkout.
