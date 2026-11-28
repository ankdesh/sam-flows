"""Parse a log and save separate files for successful and failed requests."""
import json
import runpy
import sys
from pathlib import Path


def parse(lines, timestamp_format):
    success, failure, bad = [], [], 0
    separator = "|" if timestamp_format == "alternate" else None
    for line in lines:
        try:
            _, status, duration = line.split(separator)
            code, elapsed = int(status), int(duration)
            if not 100 <= code <= 599 or not 0 <= elapsed <= 2**31 - 1:
                raise ValueError("Invalid request record")
        except ValueError:
            bad += 1
            continue
        (failure if code >= 400 else success).append(elapsed)
    return success, failure, bad


def execute(request):
    inputs = request["inputs"]
    program = request["derivedParameters"].get("program")
    parser = parse
    if program:
        path = Path(request["workflowDirectory"]) / program["path"]
        parser = runpy.run_path(str(path))["parse"]
    with (Path(request["workflowDirectory"]) / inputs["file"]).open(encoding="utf-8") as log:
        from itertools import islice
        lines = list(islice(log, request["hyperparameters"]["limit"]))
    success, failure, bad = parser(lines, inputs["format"])
    groups = []
    for group, values in [("success", success), ("failure", failure)]:
        path = Path(request["outputDirectory"]) / (group + ".txt")
        path.write_text("".join(f"{item}\n" for item in values), encoding="ascii")
        groups.append({"group": group, "file": str(path)})
    return {
        "groups": groups,
        "batch": request["executionId"],
        "retry": inputs["format"] == "primary" and bad > 0,
    }


if __name__ == "__main__":
    output = execute(json.loads(sys.stdin.readline()))
    print(json.dumps({"type": "result", "status": "succeeded", "outputs": output}))
