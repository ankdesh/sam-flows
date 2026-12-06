"""Schedule step executions from committed results."""
import asyncio
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from .contracts import (
    WorkflowError, bind, check, diagnostic, encode, pointer, read_catalog,
    schema, verify_programs,
)
from .worker import dispatch, failure, snapshot


def active(run):
    return run["status"] in ("queued", "running")


def step_for(run, step_id):
    return next(step for step in run["workflow"]["workflow"] if step["id"] == step_id)


def add_event(run, events, event_type, execution=None, **fields):
    run["sequence"] += 1
    event = {
        "id": str(uuid4()), "runId": run["id"], "sequence": run["sequence"], "type": event_type,
        "timestamp": datetime.now(timezone.utc).isoformat(), **fields,
    }
    if execution is not None:
        event.update(executionId=execution["id"], stepId=execution["stepId"],
                     operationId=execution["operationId"], parents=execution["parents"])
        if execution["attempts"]:
            event["attemptId"] = execution["attempts"][-1]
        for key in ("executorId", "executorDigest"):
            if key in execution:
                event[key] = execution[key]
    check(schema("event"), event, "event")
    events.append(event)
    return event


def enqueue(run, events, step, inputs, parents):
    limits = run["workflow"].get("hyperparameters", {}).get("limits", {})
    total = limits.get("run", 10000)
    per_operation = limits.get("operations", {}).get(step["operation"], 1000)
    if (total != -1 and len(run["executions"]) >= total) or (
        per_operation != -1 and sum(execution["operationId"] == step["operation"]
                                    for execution in run["executions"]) >= per_operation
    ):
        raise WorkflowError("EXECUTION_LIMIT", f"Execution limit reached for {step['operation']}")
    execution = dict(id=str(uuid4()), stepId=step["id"], operationId=step["operation"], inputs=inputs,
                parents=parents, attempts=[], status="ready")
    run["executions"].append(execution)
    add_event(run, events, "step.ready", execution)


def route(run, events, execution, output, parent):
    transitions = step_for(run, execution["stepId"]).get("transitions", [])
    matched = [rule for rule in transitions if not rule.get("otherwise") and (
        "when" not in rule or encode(pointer(output, rule["when"]["pointer"])) == encode(rule["when"]["equals"])
    )]
    for rule in matched or [rule for rule in transitions if rule.get("otherwise")]:
        target = step_for(run, rule["to"])
        items = pointer(output, rule["each"]) if "each" in rule else [None]
        if not isinstance(items, list):
            raise WorkflowError("FAN_OUT", "Fan-out requires an array.")
        for item in items:
            data = dict(workflowInput=run["inputs"], input=execution["inputs"], output=output, item=item)
            inputs = bind(rule["inputs"], **data)
            if "join" not in target:
                enqueue(run, events, target, inputs, [parent])
                continue
            key = bind({"key": rule["joinKey"]}, **data)["key"]
            if type(key) not in (str, int, float):
                raise WorkflowError("JOIN_KEY", "Use a string or number join key.")
            if type(key) is float and key.is_integer():
                key = int(key)
            record = run["joins"].setdefault(encode([target["id"], key]), {"inputs": {}, "parents": []})
            for name, value in inputs.items():
                if name in record["inputs"]:
                    raise WorkflowError("JOIN_DUPLICATE", f"Repeated join input: {target['id']}/{name}")
                record["inputs"][name] = value
            record["parents"].append(parent)
            if all(name in record["inputs"] for name in target["join"]["required"]):
                enqueue(run, events, target, record["inputs"], record["parents"])
                record["fired"] = True


def fail_run(run, events, error):
    if active(run):
        run.update(status="failed", error=error)
        add_event(run, events, "run.failed", error=error)


def settle(run, events):
    if not active(run) or any(execution["status"] == "active" for execution in run["executions"]):
        return
    if run.get("cancelRequested"):
        for execution in run["executions"]:
            if execution["status"] == "ready":
                execution["status"] = "cancelled"
        run["status"] = "cancelled"
    elif any(execution["status"] == "ready" for execution in run["executions"]):
        return
    elif any(execution["status"] == "interrupted" for execution in run["executions"]):
        run["status"] = "interrupted"
    elif any(not group.get("fired") for group in run["joins"].values()):
        fail_run(run, events, {"code": "INCOMPLETE_JOIN", "message": "Required join inputs did not arrive."})
        return
    else:
        run["status"] = "succeeded"
    add_event(run, events, "run." + run["status"])


class Engine:
    def __init__(self, store, concurrency=4):
        self.store = store
        self.concurrency = concurrency
        self.running = {}

    def admit(self, workflow, inputs, path):
        if workflow["kind"] != "resolved":
            raise WorkflowError("WORKFLOW_KIND", "Start a run with resolved workflow YAML.")
        check(workflow["inputs"], inputs, "workflow inputs")
        run = dict(id=str(uuid4()), workflow=workflow, directory=str(path.parent), inputs=inputs,
                   status="queued", sequence=0, executions=[], joins={})
        events = []
        accepted = add_event(run, events, "run.accepted")
        entry = step_for(run, workflow["entry"])
        enqueue(run, events, entry, bind(entry.get("inputs", {}), workflowInput=inputs), [accepted["id"]])
        self.store.insert(run, events)
        return run

    def recover(self):
        def apply(run, events):
            for execution in run["executions"]:
                if execution["status"] == "active":
                    execution["status"] = "interrupted"
                    add_event(run, events, "step.interrupted", execution, error={
                        "code": "OUTCOME_UNKNOWN", "message": "Scheduler stopped with an active attempt.",
                    })
            settle(run, events)

        for run in self.store.runs():
            if any(execution["status"] == "active" for execution in run["executions"]):
                self.store.change(run["id"], apply)

    def cancel(self, run_id):
        def apply(run, events):
            if active(run) or run["status"] == "interrupted":
                if run["status"] == "interrupted":
                    run["status"] = "running"
                run["cancelRequested"] = True
                settle(run, events)
        return self.store.change(run_id, apply)

    def abandon(self, run_id):
        def apply(run, events):
            if run["status"] != "interrupted":
                raise WorkflowError("RUN_STATUS", "Only interrupted runs can be abandoned.")
            run["status"] = "abandoned"
            add_event(run, events, "run.abandoned")
        return self.store.change(run_id, apply)

    def retry(self, run_id, execution_id):
        def apply(run, events):
            execution = next((execution for execution in run["executions"] if execution["id"] == execution_id), None)
            if not execution or execution["status"] != "interrupted" or run["status"] not in ("interrupted", "queued", "running"):
                raise WorkflowError("RETRY_DECISION", "Select an interrupted step execution in an unfinished run.")
            operations, _ = read_catalog(run["workflow"].get("application"))
            if not operations.get(execution["operationId"], {}).get("retrySafe"):
                raise WorkflowError("UNSAFE_RETRY", "Operation does not allow retry.")
            run["status"] = "queued"
            execution["status"] = "ready"
            for key in ("executorId", "executorDigest", "outputContract"):
                execution.pop(key, None)
            add_event(run, events, "step.retry", execution)
        return self.store.change(run_id, apply)

    def complete(self, run_id, execution_id, attempt_id, result):
        def apply(run, events):
            execution = next((execution for execution in run["executions"] if execution["id"] == execution_id), None)
            if not execution or execution["status"] != "active" or execution["attempts"][-1] != attempt_id:
                return
            try:
                check(schema("result"), result, "worker result")
                execution["status"] = result["status"]
                if result["status"] == "succeeded":
                    check(execution["outputContract"], result["outputs"], "operation outputs")
                    execution["outputs"] = result["outputs"]
                    event = add_event(run, events, "step.succeeded", execution, outputs=result["outputs"])
                    if active(run) and not run.get("cancelRequested"):
                        size, joins = len(run["executions"]), deepcopy(run["joins"])
                        try:
                            route(run, events, execution, result["outputs"], event["id"])
                        except Exception as error:
                            del run["executions"][size:]
                            run["joins"] = joins
                            del events[events.index(event) + 1:]
                            run["sequence"] = event["sequence"]
                            fail_run(run, events, diagnostic(error))
                else:
                    add_event(run, events, f"step.{result['status']}", execution, error=result["error"])
                    if result["status"] == "failed" and not run.get("cancelRequested"):
                        fail_run(run, events, result["error"])
            except Exception as error:
                execution["status"] = "failed"
                detail = diagnostic(error)
                add_event(run, events, "step.failed", execution, error=detail)
                fail_run(run, events, detail)
            settle(run, events)
        self.store.change(run_id, apply)

    def launch(self, run, execution):
        attempt_id = str(uuid4())
        step = step_for(run, execution["stepId"])
        try:
            operations, executors = read_catalog(run["workflow"].get("application"))
            operation = operations[execution["operationId"]]
            executor = executors[operation["executor"]]
            hyperparameters = step.get("hyperparameters", {})
            derived = step.get("derivedParameters", {})
            check(operation["hyperparameters"], hyperparameters, "hyperparameters")
            check(operation["derivedParameters"], derived, "derived parameters")
            check(operation["inputs"], execution["inputs"], "inputs")
            verify_programs(derived, run["directory"])
            output = self.store.directory / "artifacts" / run["id"] / execution["id"] / attempt_id
            output.mkdir(parents=True, exist_ok=True)
            pinned, code = snapshot(executor, output)
            request = dict(
                type="execute", runId=run["id"], stepId=step["id"], operationId=operation["id"], executorId=executor["id"],
                executionId=execution["id"], attemptId=attempt_id, inputs=execution["inputs"], hyperparameters=hyperparameters,
                derivedParameters=derived, operationDirectory=operation["directory"],
                workflowDirectory=run["directory"], outputDirectory=str(output),
            )

            def claim(current, events):
                if not active(current) or current.get("cancelRequested"):
                    return
                claimed = next(item for item in current["executions"] if item["id"] == execution["id"])
                claimed.update(status="active", executorId=executor["id"], executorDigest=code,
                               outputContract=operation["outputs"])
                claimed["attempts"].append(attempt_id)
                current["status"] = "running"
                add_event(current, events, "step.dispatched", claimed)

            updated = self.store.change(run["id"], claim)
            if any(attempt_id in item["attempts"] for item in updated["executions"]):
                self.running[execution["id"]] = (
                    run["id"], attempt_id, asyncio.create_task(dispatch(pinned, request, operation["timeoutMs"])),
                )
        except Exception as error:
            self.store.change(run["id"], lambda current, events: fail_run(current, events, diagnostic(error)))

    async def drive(self, until=None, stopped=None):
        def collect():
            for execution, (run_id, attempt, work) in list(self.running.items()):
                if work.done():
                    try:
                        result = work.result()
                    except asyncio.CancelledError:
                        result = failure("CANCELLED", "Worker was stopped.", "cancelled")
                    except Exception as error:
                        result = failure("DISPATCH", str(error))
                    self.complete(run_id, execution, attempt, result)
                    del self.running[execution]

        try:
            while stopped is None or not stopped.is_set():
                collect()
                for run in self.store.runs():
                    if run.get("cancelRequested") or run["status"] == "failed":
                        for run_id, _, work in self.running.values():
                            if run_id == run["id"] and not work.cancelling():
                                work.cancel()
                        if active(run):
                            self.store.change(run["id"], settle)
                        continue
                    if not active(run):
                        continue
                    for execution in run["executions"]:
                        if len(self.running) >= self.concurrency:
                            break
                        if execution["status"] == "ready":
                            self.launch(run, execution)
                if until and not active(self.store.get(until)) and not any(
                    run_id == until for run_id, _, _ in self.running.values()
                ):
                    break
                if self.running:
                    await asyncio.wait([work for _, _, work in self.running.values()],
                                       timeout=0.04, return_when=asyncio.FIRST_COMPLETED)
                else:
                    await asyncio.sleep(0.04)
        finally:
            if stopped is not None and stopped.is_set():
                # A scheduler shutdown leaves claims for recovery.
                work = [handle for _, _, handle in self.running.values()]
                for handle in work:
                    if not handle.cancelling():
                        handle.cancel()
                await asyncio.gather(*work, return_exceptions=True)
                self.running.clear()
                self.recover()
            elif self.running:
                await asyncio.gather(*(handle for _, _, handle in self.running.values()), return_exceptions=True)
                collect()
