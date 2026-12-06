# Log analysis

Use the [log analysis setup](../../README.md#run-the-log-analysis-application) to install Python packages and build the Node runner. Each workflow in this application accepts a JSON file of workflow inputs. Use an absolute log path in that JSON file when you save a resolved workflow outside the application folder.

## Prepare and replay an extraction

1. Run `detect-log-format/resolved.yaml` with the `dsh` `workflow-runner-ai` profile. Copy the `infer` step execution output into `SETTINGS.json` under the key `parse`. You can also supply your own hyperparameters. For the checked-in fixture, use `{"parse":{"log_format":"<Level>: <Content>","depth":4,"st":0.4}}`.
2. Resolve `log-extraction-context/template.yaml` with `--values SETTINGS.json`. Run the resolved workflow with the input log and a `query` string. Save the `describe` step execution output in `CONTEXT.json` and add a `query` string. Add `fields` as a list of expected JSON keys if you need specific output keys.
3. Run `workflow-runner-ai resolve` on `extract-log-values/template.yaml`. Pass `--values SETTINGS.json --context CONTEXT.json --output RESOLVED.yaml`. The program verifier checks the generated Python program before resolution saves the resolved workflow.
4. Run the resolved workflow with the Node or Python runner and the original workflow inputs JSON. Keep its `.workflow-programs` directory with the YAML file. Read the answer from `resultFile` in the `extract` step execution output.

The generated Python program can inspect `df` and use approved functions from `pandas`, `re`, and `ast`. The program verifier reports the name of any unapproved module. Approve a module before you add it to the allowlist in the executor verifier.

For live OpenAI runs, use a verified `dsh` installation and configure its OpenAI route. Add this entry to the `workflow-runner-ai` profile's `cordis.patch.yml`. Set `OPENAI_API_KEY` in the host environment.

```yaml
- id: llm-pi-ai
  config:
    providers:
      openai:
        apiKeyEnv: OPENAI_API_KEY
```

Set `WORKFLOW_MODEL_PROVIDER=openai` and `WORKFLOW_MODEL_NAME=gpt-4o-mini`.

## Compare with the source tool

Run these commands from the checkout root. The benchmark reads four local logs and scores 19 parsing and extraction cases. The fixed responses contain prebuilt programs that read the logs. The adapter passes expected field names to the model, and the evaluator checks the expected values.

```sh
python3 applications/log-analysis/benchmark.py \
  --dataset-root PATH_TO_LOG_ANALYSIS_DATASET --legacy-root PATH_TO_SAF_WFS \
  --fixed applications/log-analysis/fixtures/benchmark-fixed.json --output /tmp/log-fixed.json
python3 applications/log-analysis/benchmark.py \
  --dataset-root PATH_TO_LOG_ANALYSIS_DATASET --legacy-root PATH_TO_SAF_WFS \
  --live --output /tmp/log-live.json
```

The source checkout needs its Mojo environment in `.venv`. Pass `--model-command` if the `dsh` installation lives in a separate directory. The output report records per-case answers, scores, errors, durations, and replay comparisons for both hosts.
