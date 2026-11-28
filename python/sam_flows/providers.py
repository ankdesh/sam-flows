"""Access the selected model from the Python host."""
import os
from .contracts import WorkflowError


def generate(prompt):
    provider = os.environ.get("WORKFLOW_MODEL_PROVIDER")
    model = os.environ.get("WORKFLOW_MODEL_NAME")
    if not model:
        raise WorkflowError("MODEL_CONFIG", "Set WORKFLOW_MODEL_PROVIDER and WORKFLOW_MODEL_NAME.")
    if provider == "amazon-bedrock":
        import boto3
        from botocore.config import Config
        config = Config(connect_timeout=5, read_timeout=45, retries={"total_max_attempts": 1})
        response = boto3.client("bedrock-runtime", config=config).converse(
            modelId=model, messages=[{"role": "user", "content": [{"text": prompt}]}],
            inferenceConfig={"maxTokens": 4096},
        )
        text = "".join(block.get("text", "") for block in response["output"]["message"]["content"])
        complete = response["stopReason"] in ("end_turn", "stop_sequence")
    elif provider == "openai":
        from openai import OpenAI
        response = OpenAI(timeout=45, max_retries=0).responses.create(model=model, input=prompt, max_output_tokens=4096)
        text, complete = response.output_text, response.status == "completed"
    else:
        raise WorkflowError("MODEL_CONFIG", "Choose amazon-bedrock or openai for the Python host.")
    if not complete or not text.strip() or len(text) > 65536:
        raise WorkflowError("MODEL_OUTPUT", "Model did not return a complete text result within the limit.")
    return text.strip()
