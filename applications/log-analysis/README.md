# Log analysis

Use the [log analysis setup](../../README.md#run-the-log-analysis-application) to install the Python packages and build the Node runner. Each workflow accepts an input JSON file. Use an absolute log path in that file when you save resolved YAML outside the application.

## Prepare and replay an extraction

1. Run `detect-log-format/resolved.yaml` with the dsh `workflow-runner-ai` profile. Copy the infer step output into a JSON file under the key `parse`. You can also supply your own settings. For the checked-in fixture, use `{"parse":{"log_format":"<Level>: <Content>","depth":4,"st":0.4}}`.
2. Resolve `log-extraction-context/template.yaml` with `--values SETTINGS.json`. Run the resolved YAML with the input log and a `query` string. Save the describe step output in `CONTEXT.json` and add a `query` string. Add `fields` as a list of expected field names if you need specific JSON keys.
3. Use `workflow-runner-ai resolve` on `extract-log-values/template.yaml`. Pass `--values SETTINGS.json --context CONTEXT.json --output RESOLVED.yaml`. The resolver verifies the Python program before it saves the resolved workflow.
4. Run the resolved YAML with the Node or Python runner and the original input JSON. Keep its `.workflow-programs` directory with the YAML. Read the result from the extract step’s `resultFile`.

The program can inspect `df` and use approved analysis functions from `pandas`, `re`, and `ast`. The verifier reports the name of an unapproved module. Get approval before adding it to the list in the executor verifier.

For live OpenAI runs, use a verified dsh installation and configure its OpenAI route. Add this entry to the AI runner profile’s `cordis.patch.yml`. Set the credential in the host environment.

```yaml
- id: llm-pi-ai
  config:
    providers:
      openai:
        apiKeyEnv: OPENAI_API_KEY
```

Set `WORKFLOW_MODEL_PROVIDER=openai` and `WORKFLOW_MODEL_NAME=gpt-4o-mini`.

## Compare with the source tool

Run these commands from the checkout root. The dataset evaluator reads four local logs and scores 19 parsing and extraction cases. The fixed responses contain programs that read the logs. The adapter passes expected field names to the model, and the evaluator keeps the expected values.

```sh
python3 applications/log-analysis/benchmark.py \
  --dataset-root PATH_TO_LOG_ANALYSIS_DATASET --legacy-root PATH_TO_SAF_WFS \
  --fixed applications/log-analysis/fixtures/benchmark-fixed.json --output /tmp/log-fixed.json
python3 applications/log-analysis/benchmark.py \
  --dataset-root PATH_TO_LOG_ANALYSIS_DATASET --legacy-root PATH_TO_SAF_WFS \
  --live --output /tmp/log-live.json
```

The source checkout needs its Mojo environment in `.venv`. Set `--model-command` if the dsh installation is in a separate directory. The reports include per-case answers, scores, errors, durations, and both hosts’ replay comparison.
