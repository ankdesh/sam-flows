# Use sam-flows with dsh Web and Amazon Bedrock

Use a [verified dsh installation](../README.md#use-dsh-web-and-model-access). Configure AWS credentials in the host. For the Claude Sonnet 4.6 US inference profile, set `AWS_REGION=us-east-1` and make sure your account can call the profile.

## Draft and accept a workflow

1. Start `node scripts/launch.mjs workflow-author --host 127.0.0.1 --no-open`.
2. Open the URL printed by dsh. Choose Claude Sonnet 4.6 (US) from the Amazon Bedrock route.
3. Ask dsh to list the operations. Ask it to draft a YAML v2 workflow that uses the preview operation. Give it a title and two example log lines.
4. Ask dsh to validate and stage the template. Read the staged YAML and the draft information.

The screenshots show the model picker and draft review flow. They come from the earlier v1 tutorial. The v2 template uses an operation ID in each step.

![Select the Bedrock model](media/bedrock-workflow/01-select-bedrock.png)

![Enter the workflow request](media/bedrock-workflow/02-enter-workflow-request.png)

![Read the draft receipt](media/bedrock-workflow/03-read-draft-receipt.png)

Accept the exact draft. Copy the saved path from the acceptance receipt.

```sh
node scripts/launch.mjs workflow-runner accept-draft DRAFT_ID --digest DIGEST --revision REVISION
node scripts/launch.mjs workflow-runner resolve TEMPLATE_PATH --output preview.resolved.yaml
node scripts/launch.mjs workflow-runner run preview.resolved.yaml
```

## Resolve a generated Python parser

Use the supplied template. The model uses the prompt and optional context to generate a parser. Resolution saves the program and its reference. The ordinary runner can run this resolved workflow without making a model call.

Enable the `amazon-bedrock` provider in the `workflow-runner-ai` dsh profile. Start the profile once to create its files. Add this entry to its `cordis.patch.yml`. Keep the AWS credentials in the host environment.

```yaml
- id: llm-pi-ai
  config:
    providers:
      amazon-bedrock: {}
```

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

Keep the resolved YAML with its `.workflow-programs` directory. To test live model access at runtime, run `model-smoke.resolved.yaml` with `workflow-runner-ai` or the Python CLI with its model dependencies installed.
