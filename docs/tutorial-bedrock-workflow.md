# Use sam-flows with dsh Web and Amazon Bedrock

Use a [verified dsh installation](../README.md#use-dsh-web-and-model-access). Configure AWS credentials in the host environment. For the Claude Sonnet 4.6 US inference profile, set `AWS_REGION=us-east-1` and confirm your account can call that profile.

## Draft and accept a workflow

1. Start `dsh` chat with `node scripts/launch.mjs workflow-author --host 127.0.0.1 --no-open`.
2. Open the URL printed by `dsh`. Select Claude Sonnet 4.6 (US) from the Amazon Bedrock route.
3. Ask the Assistant to list operations from the catalog. Ask it to write a v2 workflow template that uses the `format-preview` operation. Give it a title and two example log lines.
4. Ask the Assistant to validate and create a staged draft for the workflow template. Read the staged YAML, draft ID, digest, and workspace revision.

The screenshots below show the model picker and staged draft review flow. They come from the earlier v1 tutorial. A v2 workflow template names an operation ID in each workflow step.

![Select the Bedrock model](media/bedrock-workflow/01-select-bedrock.png)

![Enter the workflow request](media/bedrock-workflow/02-enter-workflow-request.png)

![Read the draft receipt](media/bedrock-workflow/03-read-draft-receipt.png)

Accept the exact staged draft. Copy the saved workflow file path from the acceptance receipt.

```sh
node scripts/launch.mjs workflow-runner accept-draft DRAFT_ID --digest DIGEST --revision REVISION
node scripts/launch.mjs workflow-runner resolve TEMPLATE_PATH --output preview.resolved.yaml
node scripts/launch.mjs workflow-runner run preview.resolved.yaml
```

## Resolve a generated Python parser

Start from the supplied workflow template. The resolver calls a model with the generation prompt and preparation context to write a Python parser. Resolution saves the generated program and records its file reference in `derivedParameters`. The standard runner executes the resolved workflow without calling a model.

Enable the `amazon-bedrock` model provider in the `workflow-runner-ai` profile. Start the profile once to create its files. Add this entry to its `cordis.patch.yml`. Keep AWS credentials in the host environment.

```yaml
- id: llm-pi-ai
  config:
    providers:
      amazon-bedrock: {}
```

Run resolution and execution with these commands:

```sh
export AWS_REGION=us-east-1
export WORKFLOW_MODEL_PROVIDER=amazon-bedrock
export WORKFLOW_MODEL_NAME=us.anthropic.claude-sonnet-4-6
flow_dir=applications/log-analysis/workflows/log-report
printf '{"sample":"10:00 200 10\\n10:01 500 20"}\n' > parser-context.json
node scripts/launch.mjs workflow-runner-ai resolve "$flow_dir/generated.template.yaml" \
  --context parser-context.json --output "$flow_dir/generated.resolved.yaml"
node scripts/launch.mjs workflow-runner run "$flow_dir/generated.resolved.yaml" --inputs "$flow_dir/normal.inputs.json"
```

Keep the resolved workflow with its `.workflow-programs` directory. To test live model access during a run, run `model-smoke.resolved.yaml` with `workflow-runner-ai` or the Python runner with its `models` extra installed.
