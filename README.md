# sam-flows

sam-flows runs workflows with `dsh` or the standalone Python host. An application groups workflows that share a common purpose and owns its application operations. Workflows can also use the shared catalog. Each workflow step names one operation. Each operation references one executor. Several operations can reference the same executor.

See the [terminology guide](docs/TERMINOLOGY.md) and [directory diagram](docs/media/architecture/workflow-package-locations.png) ([Mermaid source](docs/media/architecture/workflow-package-locations.mmd)).

## Build and test

Use Linux, Node 24.9 or newer, Python 3.12 or newer, a C compiler, and `flock`. Python needs `PyYAML` and `jsonschema`. Install the `models` extra for native Amazon Bedrock and OpenAI access.

```sh
npm ci
npm test
python3 -m pip install -e './python[models]'
npm run test:conformance
```

## Run the log analysis application

Install the `log-analysis` Python extra. Select that Python interpreter for the workers. Set `WORKFLOW_ROOT` when you run outside this checkout.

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

Read the extraction answer from `resultFile` in the `extract` step execution output. The `log-analysis` application also includes workflows for stats, format detection, saved format replay, ranked templates, and parameter lookup.

For a new log format or query, run the [preparation and replay steps](applications/log-analysis/README.md). To run offline checks with the log executors, set `WORKFLOW_PYTHON` as shown above. Then run `npm test` and `npm run test:conformance`.

## Run the sample log report

Use a resolved workflow file and one JSON file of workflow inputs. Both commands below use the same resolved workflow, operation manifests, and executor files.

```sh
flow_dir=applications/log-analysis/workflows/log-report
node scripts/workflow-v2.mjs run "$flow_dir/resolved.yaml" --inputs "$flow_dir/normal.inputs.json"
PYTHONPATH=python python3 -m sam_flows run "$flow_dir/resolved.yaml" --inputs "$flow_dir/alternate.inputs.json"
```

The workflow parses the log, runs the metrics binary once per group, and joins the two results by batch key. The alternate fixture follows a back edge and parses the log again. The saved report path is in the output of the last step execution.

Use `serve` to run the runner in scheduler mode and process queued runs. Submit runs with `run --queue` while the scheduler is active. Use `status RUN` to inspect run state and `events RUN` to inspect run events. Use `resume RUN` after a restart. To start a retry for an interrupted step execution that permits retry, use `retry RUN --execution ID --acknowledge`. Use `cancel RUN` to stop a run or `abandon RUN` to close an interrupted run.

Each host has its own default state directory. Use `WORKFLOW_STATE` to select a state directory for a host. Run one scheduler per state directory. Use `WORKFLOW_CATALOG` to point to another directory that holds `operations` and `executors`. Set `WORKFLOW_ROOT` to the checkout when you run an installed Python CLI outside the checkout.

## Define a workflow

Run `scripts/setup-all.sh` to install locked npm dependencies and build the editor and executors. Run `scripts/serve-all.sh start` to start the workflow editor and its scheduler. See the [workflow editor guide](docs/workflow-editor.md) for configuration and service commands.

A workflow can declare an application with `application: log-analysis`. The runner loads the application operations from `applications/log-analysis/operations` and adds them to the shared catalog. An operation ID must occur once in that combined catalog. A workflow without an application uses only the shared catalog. Use `catalog --application log-analysis` to list the combined catalog.

Start with a workflow template. Resolve it with the `dsh` runner. Pass hyperparameter overrides in a JSON object keyed by step ID with `--values`. Pass preparation context to model resolvers with `--context`. A resolved workflow stores concrete hyperparameter and derived parameter values. It can reference a generated program file beside the YAML file. Keep those files together when you move a resolved workflow.

A transition uses `to` and named `inputs`. Each data link binds a literal value or a JSON Pointer into the workflow input, current step input, current step output, or current fan-out item. A transition can use `when` to match an output value or `otherwise` when no other transition matches. Use `each` on a transition to create a fan-out with one step execution per array item. Use `joinKey` on incoming transitions to a step that declares `join.required`.

Set execution limits under `hyperparameters.limits` in workflow configuration. Set `run` for the whole run and `operations` for per-operation limits. Use `-1` to disable a limit. The defaults are `10000` per run and `1000` per operation. A retry reuses the step execution that already exists.

## Use dsh Web and model access

For an approved shared release, install from private GitHub Packages with `npm ci` and run `npm run build`. Configure npm read access for the `@ankdesh` scope. The release pin in `harness.lock.json` identifies the tested `dsh` release. Keep the previous release pin and lockfile to restore the previous installation.

For local development before adoption, build a verified `dsh` installation from the pinned fork archives:

```sh
release_dir="$PWD/.workflow-state/consumer"
mkdir -p "$release_dir"
node scripts/pack-fork.mjs ../ankdesh-dsh-sync "$release_dir/archives"
node scripts/verify-archives.mjs "$release_dir/archives" "$release_dir/product" ../ankdesh-dsh-sync
cd "$release_dir/product"
node scripts/smoke-dsh.mjs
```

Start `dsh` Web chat with `node scripts/launch.mjs workflow-author --host 127.0.0.1 --no-open`. Ask the Assistant to list the catalog and create a staged draft for a workflow, operation, or executor. Use the reported draft ID, digest, and workspace revision with `workflow-runner accept-draft`. Use `workflow-runner-ai` for commands that need a model. Both `dsh` runner profiles read `WORKFLOW_MODEL_PROVIDER` and `WORKFLOW_MODEL_NAME`. Configure model provider credentials in the host.

See the [Bedrock tutorial](docs/tutorial-bedrock-workflow.md) for a complete example.

## Architecture and contracts

- [Terminology guide](docs/TERMINOLOGY.md)
- [Architecture and YAML](docs/01-architecture-and-yaml.md)
- [Events and execution](docs/02-events-and-execution.md)
- [Authoring and delivery](docs/03-authoring-and-delivery.md)
- [Workflow editor guide](docs/workflow-editor.md)

Use the v1 checkout at commit `e4b10bd` if you need to read historical v1 workflow files or saved v1 runs. The v2 runner reports a version diagnostic for v1 YAML.
