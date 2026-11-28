# sam-flows

The runner executes versioned YAML using Cordis executor plugins. The author profile uses dsh chat to draft workflows and executor source. The operator reviews and accepts an exact draft.

## Requirements and setup

Use Node 24.9 or newer on Linux x64 with glibc. Install Git, npm, tar, and util-linux `flock`. These commands expect a built fork checkout in the sibling directory `ankdesh-dsh-sync`. See `examples/flow-package-smoke/README.md` in that checkout for build prerequisites.

From this directory:

```sh
npm ci
npm test

release_dir="$PWD/.workflow-state/consumer"
mkdir -p "$release_dir"
node scripts/pack-fork.mjs ../ankdesh-dsh-sync "$release_dir/archives"
node scripts/verify-archives.mjs "$release_dir/archives" "$release_dir/product" ../ankdesh-dsh-sync
cd "$release_dir/product"
```

The installer checks the fork commit, archive checksums, and package lock integrity. It uses the fork's stock CLI package set so the Web and runner profiles can use the same install. The install script pins the external LibreOffice dependency to its original public package because the fork packer rescopes its name. Use a new `release_dir` for another clean install.

## Run the example

```sh
node scripts/launch.mjs workflow-runner validate examples/log-report.template.yaml
node scripts/launch.mjs workflow-runner resolve examples/log-report.template.yaml --output /tmp/log-report.resolved.yaml
node scripts/launch.mjs workflow-runner run /tmp/log-report.resolved.yaml
```

The run returns JSON with `status: "succeeded"`. Its report starts with `Log preview` and contains the first two lines of the sample. Use `status RUN_ID` and `events RUN_ID` to inspect a run. Add `--queue` to `run` to admit a resolved workflow without dispatching it.

## Draft in chat

```sh
node scripts/launch.mjs workflow-author --host 127.0.0.1 --no-open
```

Open the URL printed by dsh and configure a model in dsh. Ask the assistant to list the executor contracts, draft a workflow, validate it, and stage it. Use the draft ID, digest, and revision from chat:

```sh
node scripts/launch.mjs workflow-runner accept-draft DRAFT_ID --digest DIGEST --revision REVISION
```

The receipt includes the saved path. For an executor draft, review the source and run `node --check executor.mjs` and `node --test fixture.test.mjs` from the accepted directory. Set `WORKFLOW_EXECUTORS` to a JSON array of entries such as `[{"executor":{"id":"text.count","version":"1.0.0"},"digest":"sha256:..."}]`. Launch the runner again. Check `catalog` for the exact ID and version. Restart the author profile with the same setting to make the new executor available in chat.

Set `WORKFLOW_WORKSPACE`, `WORKFLOW_STATE`, and `WORKFLOW_DSH_HOME` to share one workspace or choose separate environments. Defaults are under `.workflow-state/` in the current directory. If you move the installed product and keep the same dsh home, launch once with `WORKFLOW_REFRESH_PROFILE=1` to refresh the managed profile links.

## AI during resolution or execution

Set `WORKFLOW_MODEL_PROVIDER` and `WORKFLOW_MODEL_NAME` to an available dsh route and model. Use `workflow-runner-ai` to enable the sample AI plugins. The author profile sees the same contracts when launched with those settings.

- `text.ai-title@1.0.0` can fill a missing title during resolution. Its executor uses the stored title and input lines.
- `text.ai-summary@1.0.0` needs a literal title and uses a model when the operation executes.

Use the dsh provider configuration for credentials. Run `node scripts/smoke-dsh.mjs` inside the verified install to exercise the packaged authoring path against a scripted local provider.

## Recover a run

Use `resume RUN_ID` after a restart. A queued operation can continue. A claimed operation without a committed outcome appears as interrupted. Inspect it with `status` and `events`. Use `retry RUN_ID --acknowledge` only if the catalog marks the current executor retry-safe. The retry keeps the operation key and gets a new attempt ID. Use `abandon RUN_ID` to close an interrupted run. Use `cancel RUN_ID` to request a stop of a queued or active run.

See the [architecture plan](docs/01-architecture-and-yaml.md), [execution plan](docs/02-events-and-execution.md), and [authoring plan](docs/03-authoring-and-delivery.md).

The [Bedrock and dsh Web tutorial](docs/tutorial-bedrock-workflow.md) shows a complete draft-to-run example with screenshots.
