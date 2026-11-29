"""Score the migrated and legacy workflows with the dataset evaluator."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = Path(__file__).resolve().parent / "workflows"
NODE_RUNNER = ["node", str(ROOT / "scripts/workflow-v2.mjs")]
DOMAINS = "loghub_hdfs,loghub_bgl,mobile_logcat"


def save(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
    return str(path)


def shell(args, cwd, env, timeout=90):
    return subprocess.run(args, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          text=True, timeout=timeout, check=False)


def cli(command, args, env):
    result = shell(command + args, ROOT, env)
    if result.returncode:
        for line in reversed((result.stdout + "\n" + result.stderr).splitlines()):
            if not line.startswith("{"):
                continue
            try:
                error = json.loads(line).get("error") or {}
                if error.get("code"):
                    raise RuntimeError(f"{error['code']}: {error.get('message', '')}")
            except (json.JSONDecodeError, AttributeError):
                continue
        raise RuntimeError(f"Command {args[0]} exited with status {result.returncode}.")
    return json.loads(result.stdout)


def model_cli(command, args, env):
    try:
        return cli(command, args, env)
    except RuntimeError as error:
        failure = str(error)
        if not failure.startswith("MODEL_PROVIDER:") or not any(code in failure for code in ("TIMEOUT", "RATE_LIMIT")):
            raise
        sleep(2)
        return cli(command, args, env)


def outputs(run, step_id):
    return next(step["outputs"] for step in run["executions"] if step["stepId"] == step_id)


def hosts(env):
    return [(NODE_RUNNER, env),
            (["python3", "-m", "sam_flows"], {**env, "PYTHONPATH": str(ROOT / "python")})]


def analysis_command(args):
    return shlex.split(args.model_command) if args.model_command else [
        "node", str(ROOT / "scripts/launch.mjs"), "workflow-runner-ai"]


def prepare_mode(args, file, work, env, fixed):
    if fixed:
        return fixed["formats"][file.name]
    inputs = save(work / "inputs.json", {"file": str(file)})
    run = model_cli(analysis_command(args),
              ["run", str(WORKFLOWS / "detect-log-format/resolved.yaml"), "--inputs", inputs], env)
    return outputs(run, "infer")


def run_sam(args, case, settings, work, env, fixed):
    file = case["log_files"][0]
    inputs = save(work / "inputs.json", {"file": str(file)})
    preparation_inputs = save(work / "preparation-inputs.json", {"file": str(file), "query": case["query"]})
    values = save(work / "values.json", {"parse": settings})
    context_file = work / "parsed.yaml"
    run_file = work / "resolved.yaml"
    cli(NODE_RUNNER, ["resolve", str(WORKFLOWS / "log-extraction-context/template.yaml"),
                 "--values", values, "--output", str(context_file)], env)
    parsed = cli(NODE_RUNNER, ["run", str(context_file), "--inputs", preparation_inputs], env)
    preparation = {**outputs(parsed, "describe"), "query": case["query"], "fields": list(case["ground_truth"])}
    context = save(work / "context.json", preparation)
    command = analysis_command(args)
    if fixed:
        program = fixed["programs"][case["scenario_id"]]
        response = save(work / "response.json", program)
        command = ["node", str(Path(__file__).with_name("benchmark-resolve.mjs")), response]
    resolve = ["resolve", str(WORKFLOWS / "extract-log-values/template.yaml"),
               "--values", values, "--context", context, "--output", str(run_file)]
    replay_env = {key: value for key, value in env.items()
                  if key not in {"OPENAI_API_KEY", "WORKFLOW_MODEL_PROVIDER", "WORKFLOW_MODEL_NAME"}}
    invoke = cli if fixed else model_cli
    for attempt in range(2):
        try:
            invoke(command, resolve, env)
            answers = []
            for index, (runner, host_env) in enumerate(hosts(replay_env)):
                run = cli(runner, ["run", str(run_file), "--inputs", inputs],
                          {**host_env, "WORKFLOW_STATE": str(work / f"replay-{attempt}-{index}")})
                result_file = Path(outputs(run, "extract")["resultFile"])
                answers.append(json.loads(result_file.read_text(encoding="utf-8")))
            if answers[0] != answers[1]:
                raise RuntimeError("The two hosts returned different answers.")
            missing = set(preparation["fields"]).difference(answers[0])
            if not fixed and missing:
                raise RuntimeError("RESULT_KEYS: Use these exact missing keys: " + ", ".join(sorted(missing)))
            return answers[0]
        except RuntimeError as error:
            can_repair = str(error).startswith(("PROGRAM_POLICY:", "PROGRAM_SYNTAX:", "LOG_EXTRACTION:", "RESULT_KEYS:"))
            if fixed or attempt or not can_repair:
                raise
            preparation["verification_feedback"] = str(error)
            save(work / "context.json", preparation)


def run_legacy(args, executable, case, settings, work, env, fixed):
    file = case["log_files"][0]
    output = work / "result.json"
    if fixed:
        trace = save(work / "trace.json", [
            {"executor": "template_extractor", "action": "parse_templates", "args": {"log": file, **settings}},
            {"executor": "template_extractor", "action": "get_parsed_info", "args": {}, "output_key": "parsed"},
            {"executor": "python_runner", "action": "execute_python", "output_key": "result",
             "args": {"code": fixed["programs"][case["scenario_id"]], "inputs": {"df": "$parsed.df"}}},
        ])
    else:
        workflows = args.legacy_root / "log_analysis/workflows/verified"
        query = case["query"] + " Return a dictionary with these field names: " + ", ".join(case["ground_truth"])
        config = save(work / "model.json", {"provider": "openai", "openai": {"model": args.model}})
        trace = str(work / "trace.yaml")
        build = shell([str(executable), "--config", config, "compile", "--workflow",
                       str(workflows / "extract_info_df.yaml"), "--log", file, "--log-format", settings["log_format"],
                       "--query", query, "--out-file", trace], work, env, timeout=45)
        if build.returncode or not Path(trace).is_file():
            raise RuntimeError(f"Legacy model preparation exited with status {build.returncode}.")
        steps = yaml.safe_load(Path(trace).read_text(encoding="utf-8"))
        sources = [step["args"]["code"] for step in steps
                   if step["executor"] == "static_loader" and isinstance(step.get("args", {}).get("code"), str)]
        if len(sources) != 1:
            raise RuntimeError("The legacy model did not produce one program.")
        program = work / "legacy-program.py"
        program.write_text(sources[0], encoding="utf-8")
        verified = shell([sys.executable, str(ROOT / "executors/log-extraction/verify.py"), str(program)], work, env)
        if verified.returncode:
            raise RuntimeError("Legacy program rejected: " + verified.stderr.strip()[:512])
    command = [str(executable), "execute", "--trace", trace]
    result = shell(command + ["--log", file, "--output", str(output)], work, env)
    if result.returncode or not output.is_file():
        error = json.loads(output.read_text(encoding="utf-8")).get("error") if output.is_file() else None
        raise RuntimeError(str(error or f"Legacy CLI exited with status {result.returncode}.")[:512])
    answer = json.loads(output.read_text(encoding="utf-8"))
    if answer.get("status") in {"error", "failure"}:
        raise RuntimeError(str(answer.get("error") or "Legacy execution failed.")[:512])
    return answer


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset-root", required=True, type=Path)
    parser.add_argument("--legacy-root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--fixed", type=Path, help="JSON file with formats by input basename and programs by scenario ID.")
    mode.add_argument("--live", action="store_true")
    parser.add_argument("--model", default="gpt-4o-mini")
    parser.add_argument("--model-command", help="dsh runner command including the workflow-runner-ai profile.")
    args = parser.parse_args()
    args.legacy_root = args.legacy_root.resolve()
    sys.path.insert(0, str(args.dataset_root.resolve() / "scripts"))
    from evaluation import evaluate_scenario
    from run_evaluator import discover_scenarios

    fixed = json.loads(args.fixed.read_text()) if args.fixed else None
    env = {**os.environ, "WORKFLOW_ROOT": str(ROOT), "WORKFLOW_MODEL_PROVIDER": "openai",
           "WORKFLOW_MODEL_NAME": args.model, "OPENAI_MODEL": args.model}
    legacy_python = args.legacy_root / ".venv/bin"
    legacy_env = {**env, "PATH": str(legacy_python) + os.pathsep + env["PATH"], "VIRTUAL_ENV": str(legacy_python.parent)}
    env.setdefault("WORKFLOW_PYTHON", str(legacy_python / "python"))
    scenarios = [case for task in ("parsing", "extraction") for case in discover_scenarios(
        str(args.dataset_root.resolve() / "dataset"),
        {"domain": DOMAINS, "size": "short", "type": "single", "task": task, "guidance": "directed"})]
    if len(scenarios) != 19 or any(not case["files_exist"] for case in scenarios):
        parser.error("Expected 19 cases and all four short log inputs.")

    with TemporaryDirectory(prefix="sam-log-bench-") as scratch:
        root = Path(scratch)
        legacy = root / "legacy"
        build = shell([str(legacy_python / "mojo"), "build", "-I", str(args.legacy_root),
                       str(args.legacy_root / "log_analysis/main.mojo"), "-o", str(legacy)], root, legacy_env, timeout=180)
        if build.returncode:
            print("Could not build the legacy tool.", file=sys.stderr)
        formats = {}
        for filename in sorted({case["log_files"][0] for case in scenarios}):
            file = Path(filename)
            work = root / file.stem
            work.mkdir()
            try:
                formats[filename] = {"settings": prepare_mode(args, file, work, {**env, "WORKFLOW_STATE": str(work / "state")}, fixed)}
            except (RuntimeError, KeyError, subprocess.TimeoutExpired) as error:
                formats[filename] = {"error": str(error)}

        def score(case):
            result = {key: case[key] for key in ("domain", "task", "scenario_id")}
            file = case["log_files"][0]
            work = root / case["scenario_id"]
            work.mkdir()
            if "error" in formats[file]:
                return {**result, "blocked": formats[file]["error"]}
            settings = formats[file]["settings"]
            for name in ("sam-flows", "saf-wfs"):
                side = work / name
                side.mkdir()
                start = monotonic()
                try:
                    if name == "sam-flows":
                        answer = run_sam(args, case, settings, side, {**env, "WORKFLOW_STATE": str(side / "state")}, fixed)
                    elif build.returncode:
                        raise RuntimeError("The legacy tool did not build.")
                    else:
                        answer = run_legacy(args, legacy, case, settings, side, legacy_env, fixed)
                    result[name] = {"answer": answer, "score": evaluate_scenario(answer.copy(), case["ground_truth"])}
                except (RuntimeError, KeyError, ValueError, OSError, subprocess.TimeoutExpired) as error:
                    result[name] = {"error": str(error)}
                result[name]["seconds"] = round(monotonic() - start, 3)
            return result

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(score, scenarios))

    def passed(result, side):
        return result.get(side, {}).get("score", {}).get("all_passed", False)

    regressions = [r["scenario_id"] for r in results if passed(r, "saf-wfs") and not passed(r, "sam-flows")]
    incomplete = [r["scenario_id"] for r in results if "blocked" in r or "error" in r.get("sam-flows", {})]
    legacy_errors = [r["scenario_id"] for r in results if "error" in r.get("saf-wfs", {})]
    coverage = {(r["domain"], r["task"]) for r in results if passed(r, "sam-flows")}
    mismatches = []
    if fixed:
        for r in results:
            sam = r.get("sam-flows", {}).get("score", {}).get("field_results")
            old = r.get("saf-wfs", {}).get("score", {}).get("field_results")
            if sam and old and {k: v["actual"] for k, v in sam.items()} != {k: v["actual"] for k, v in old.items()}:
                mismatches.append(r["scenario_id"])
    summary = {"mode": "fixed" if fixed else "live", "model": args.model if args.live else None,
               "sam_passed": sum(passed(r, "sam-flows") for r in results),
               "legacy_passed": sum(passed(r, "saf-wfs") for r in results),
               "regressions": regressions, "incomplete": incomplete, "legacy_errors": legacy_errors,
               "deterministic_mismatches": mismatches, "covered_domain_tasks": sorted(coverage)}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    save(args.output, {"summary": summary, "formats": formats, "results": results})
    print(json.dumps(summary))
    blocked = any("blocked" in result for result in results)
    failed_parity = bool(fixed and (incomplete or mismatches or legacy_errors))
    return int(bool(regressions or blocked or failed_parity or len(coverage) != 6))


if __name__ == "__main__":
    sys.exit(main())
