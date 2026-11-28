# Draft and run a workflow with Bedrock and dsh Web

Use Claude Sonnet 4.6 in dsh Web to draft a workflow. Then review the saved draft, accept it, resolve its template, and run it from the terminal. The example takes two lines from a synthetic log and puts them under the heading `Log preview`.

See how the components connect in the [system overview](media/architecture/workflow-system-overview.png) and the [runner diagram](media/architecture/workflow-runner-detail.png).

## 1. Prepare two terminals

Use AWS credentials with access to the Claude Sonnet 4.6 US inference profile. You also need Node 24.9 or newer, `jq`, and the sam-flows consumer install from the [setup instructions](../README.md). Adjust `SAM_FLOWS` if your checkout is in a different directory. Set `PRODUCT` to your consumer directory if you chose a different install location.

Run this block in **both** terminals. The three `WORKFLOW_*` paths let Web and the runner share the same drafts and workspace.

```bash
export PATH="$HOME/.nvm/versions/node/v24.13.1/bin:$PATH"
SAM_FLOWS="$HOME/explore/dsh-ankdesh/sam-flows"
export PRODUCT="${PRODUCT:-$SAM_FLOWS/.workflow-state/consumer/product}"
cd "$PRODUCT"

tutorial="$SAM_FLOWS/.workflow-state/bedrock-tutorial"
export WORKFLOW_DSH_HOME="$tutorial/dsh"
export WORKFLOW_WORKSPACE="$tutorial/workspace"
export WORKFLOW_STATE="$tutorial/runs"
export AWS_REGION=us-east-1
```

## 2. Open the workflow authoring profile

Run this command in terminal 1.

```bash
node scripts/launch.mjs workflow-author \
  --patch "$HOME/.dsh/profiles/web/cordis.patch.yml" \
  --host 127.0.0.1 --port 3080 --no-open
```

Open the full URL printed in the terminal. Keep the terminal running. If dsh displays the **Preview Notice**, click **Continue**. The launch command uses the provider configuration from your Web profile and loads the workflow authoring tools.

Open the model picker beside the message box and search for `Sonnet 4.6`. Choose **Claude Sonnet 4.6 (US)** under `amazon-bedrock`. The model ID is `us.anthropic.claude-sonnet-4-6`.

![The dsh Web model picker with the Claude Sonnet 4.6 US option](media/bedrock-workflow/01-select-bedrock.png)

## 3. Ask Bedrock to stage a workflow

Paste this request into a new chat and send it.

> Draft and stage a version 1 template named log-preview-demo. Use text.sample@1.0.0 to preview two lines from this synthetic log: INFO start, WARN retry, INFO ready. Name that operation sample. Then use text.report@1.0.0 in an operation named report with the literal title "Log preview". Pass /lines from the first operation as the report's lines input. Inspect the executor contracts, validate the YAML, and use workflow_stage. Give me the exact draft ID, digest, and revision.

![The workflow request in the dsh composer with Claude Sonnet selected](media/bedrock-workflow/02-enter-workflow-request.png)

Wait for the assistant to report the **draft ID**, **digest**, and **revision**. The saved draft is the input to the review step. Use the values from your own chat.

![The live dsh chat showing the staged workflow and its draft receipt](media/bedrock-workflow/03-read-draft-receipt.png)

## 4. Review and accept the exact draft

In terminal 2, set these three variables to the values from your chat.

```bash
DRAFT_ID='paste-the-draft-id'
DIGEST='paste-the-sha256-digest'
REVISION='paste-the-sha256-revision'

jq -r '.artifact.yaml' "$WORKFLOW_WORKSPACE/.drafts/$DRAFT_ID.json"
```

Check the YAML. The `workflow` list should contain `text.sample` first and `text.report` second. Check that the sample limit is two and that the report input points to the first operation's `/lines` output.

When the draft is correct, accept it by ID, digest, and revision.

```bash
node scripts/launch.mjs workflow-runner accept-draft "$DRAFT_ID" \
  --digest "$DIGEST" --revision "$REVISION"
```

The receipt contains the saved path. For this example, the file is `$WORKFLOW_WORKSPACE/workflows/log-preview-demo.yaml`.

## 5. Resolve and run

```bash
TEMPLATE="$WORKFLOW_WORKSPACE/workflows/log-preview-demo.yaml"
RESOLVED="$WORKFLOW_WORKSPACE/log-preview-demo.resolved.yaml"
RESULT="$WORKFLOW_STATE/log-preview-demo-result.json"

node scripts/launch.mjs workflow-runner resolve "$TEMPLATE" --output "$RESOLVED"
node scripts/launch.mjs workflow-runner run "$RESOLVED" > "$RESULT"
jq -r '.status, .outputs.report.text' "$RESULT"
```

Check for this output.

```text
succeeded
Log preview
INFO start
WARN retry
```

Bedrock powers the drafting step. The runner uses the local text executors to process the approved workflow. Use this command to see the sequence of committed operation results.

```bash
node scripts/launch.mjs workflow-runner events "$(jq -r .id "$RESULT")" |
  jq -r '.[] | [.type, (.operationId // "")] | @tsv'
```

## If a step fails

- **The model is missing.** Check that you launched `workflow-author` with the Web profile patch. Restart the authoring profile after changing the patch.
- **Bedrock denies access.** Check the AWS credentials for this terminal and `AWS_REGION=us-east-1`. The account needs access to the selected inference profile and permission for streaming inference. [AWS Converse permissions](https://docs.aws.amazon.com/bedrock/latest/userguide/conversation-inference.html#conversation-inference-call)
- **The runner cannot find the draft.** Compare `WORKFLOW_WORKSPACE` in the two terminals and check the draft ID.
- **The draft is stale.** Ask the assistant to stage it again, review the new YAML, and use the new receipt.
