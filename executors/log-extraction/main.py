"""Run verified extraction code against a parsed log artifact."""
import ast
import builtins
import hashlib
import json
from pathlib import Path
import re
import sys

from verify import BUILTINS, MODULE_API, verify


def approved_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level or name not in MODULE_API or any(item not in MODULE_API[name] for item in fromlist or ()):
        raise ImportError(f"Module {name!r} requires approval before use.")
    return builtins.__import__(name, globals, locals, fromlist, level)


def json_scalar(value):
    import numpy as np

    if isinstance(value, np.generic):
        return value.item()
    raise TypeError(f"{type(value).__name__} is not a JSON value.")


def execute(request):
    import pandas as pd

    reference = request["derivedParameters"]["program"]
    directory = Path(request["workflowDirectory"]).resolve()
    path = (directory / reference["path"]).resolve(strict=True)
    if not path.is_relative_to(directory) or not path.is_file():
        raise ValueError("Choose a program file inside the workflow directory.")
    source = path.read_bytes()
    digest = "sha256:" + hashlib.sha256(source).hexdigest()
    if reference["digest"] != digest:
        raise ValueError("The prepared Python program differs from its reference.")
    program = verify(source.decode("utf-8"))
    scope = {"df": pd.read_csv(request["inputs"]["structuredFile"]), "pd": pd, "ast": ast, "re": re,
             "__builtins__": {**{name: getattr(builtins, name) for name in BUILTINS}, "__import__": approved_import}}
    exec(program, scope)
    value = scope["RESULT"]
    answer = value if isinstance(value, dict) else {"result": value}
    encoded = json.dumps(answer, default=json_scalar, allow_nan=False, ensure_ascii=False) + "\n"
    output = Path(request["outputDirectory"]) / "result.json"
    staging = output.with_suffix(".tmp")
    staging.write_text(encoded, encoding="utf-8")
    staging.replace(output)
    return {"resultFile": str(output)}


if __name__ == "__main__":
    try:
        result = {"type": "result", "status": "succeeded", "outputs": execute(json.loads(sys.stdin.readline()))}
    except Exception as error:
        result = {"type": "result", "status": "failed", "error": {"code": "LOG_EXTRACTION", "message": str(error)[:1024]}}
    print(json.dumps(result, allow_nan=False))
