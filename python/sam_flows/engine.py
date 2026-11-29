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


def add_event(run, events, event_type, task=None, **fields):
    run["sequence"] += 1
    event = {
        "id": str(uuid4()), "runId": run["id"], "sequence": run["sequence"], "type": event_type,
        "timestamp": datetime.now(timezone.utc).isoformat(), **fields,
    }
    if task is not None:
        event.update(executionId=task["id"], stepId=task["stepId"],
                     operationId=task["operationId"], parents=task["parents"])
        if task["attempts"]:
            event["attemptId"] = task["attempts"][-1]
        for key in ("executorId", "executorDigest"):
            if key in task:
                event[key] = task[key]
    check(schema("event"), event, "event")
    events.append(event)
    return event


def enqueue(run, events, step, inputs, parents):
    limits = run["workflow"].get("hyperparameters", {}).get("limits", {})
    total = limits.get("run", 10000)
    per_operation = limits.get("operations", {}).get(step["operation"], 1000)
    if (total != -1 and len(run["executions"]) >= total) or (
        per_operation != -1 and sum(task["operationId"] == step["operation"]
                                    for task in run["executions"]) >= per_operation
    ):
        raise WorkflowError("EXECUTION_LIMIT", f"Execution limit reached for {step['operation']}")
    task = dict(id=str(uuid4()), stepId=step["id"], operationId=step["operation"], inputs=inputs,
                parents=parents, attempts=[], status="ready")
    run["executions"].append(task)
    add_event(run, events, "step.ready", task)


def route(run, events, task, output, parent):
    transitions = step_for(run, task["stepId"]).get("transitions", [])
    matched = [rule for rule in transitions if not rule.get("otherwise") and (
        "when" not in rule or encode(pointer(output, rule["when"]["pointer"])) == encode(rule["when"]["equals"])
    )]
    for rule in matched or [rule for rule in transitions if rule.get("otherwise")]:
        target = step_for(run, rule["to"])
        items = pointer(output, rule["each"]) if "each" in rule else [None]
        if not isinstance(items, list):
            raise WorkflowError("FAN_OUT", "Fan-out requires an array.")
        for item in items:
            data = dict(workflowInput=run["inputs"], input=task["inputs"], output=output, item=item)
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
    if not active(run) or any(task["status"] == "active" for task in run["executions"]):
        return
    if run.get("cancelRequested"):
        for task in run["executions"]:
            if task["status"] == "ready":
                task["status"] = "cancelled"
        run["status"] = "cancelled"
    elif any(task["status"] == "ready" for task in run["executions"]):
        return
    elif any(task["status"] == "interrupted" for task in run["executions"]):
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
            for task in run["executions"]:
                if task["status"] == "active":
                    task["status"] = "interrupted"
                    add_event(run, events, "step.interrupted", task, error={
                        "code": "OUTCOME_UNKNOWN", "message": "Scheduler stopped with an active attempt.",
                    })
            settle(run, events)

        for run in self.store.runs():
            if any(task["status"] == "active" for task in run["executions"]):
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
            task = next((task for task in run["executions"] if task["id"] == execution_id), None)
            if not task or task["status"] != "interrupted" or run["status"] not in ("interrupted", "queued", "running"):
                raise WorkflowError("RETRY_DECISION", "Select an interrupted step execution in an unfinished run.")
            operations, _ = read_catalog(run["workflow"].get("application"))
            if not operations.get(task["operationId"], {}).get("retrySafe"):
                raise WorkflowError("UNSAFE_RETRY", "Operation does not allow retry.")
            run["status"] = "queued"
            task["status"] = "ready"
            for key in ("executorId", "executorDigest", "outputContract"):
                task.pop(key, None)
            add_event(run, events, "step.retry", task)
        return self.store.change(run_id, apply)

    def complete(self, run_id, execution_id, attempt_id, result):
        def apply(run, events):
            task = next((task for task in run["executions"] if task["id"] == execution_id), None)
            if not task or task["status"] != "active" or task["attempts"][-1] != attempt_id:
                return
            try:
                check(schema("result"), result, "worker result")
                task["status"] = result["status"]
                if result["status"] == "succeeded":
                    check(task["outputContract"], result["outputs"], "operation outputs")
                    task["outputs"] = result["outputs"]
                    event = add_event(run, events, "step.succeeded", task, outputs=result["outputs"])
                    if active(run) and not run.get("cancelRequested"):
                        size, joins = len(run["executions"]), deepcopy(run["joins"])
                        try:
                            route(run, events, task, result["outputs"], event["id"])
                        except Exception as error:
                            del run["executions"][size:]
                            run["joins"] = joins
                            del events[events.index(event) + 1:]
                            run["sequence"] = event["sequence"]
                            fail_run(run, events, diagnostic(error))
                else:
                    add_event(run, events, f"step.{result['status']}", task, error=result["error"])
                    if result["status"] == "failed" and not run.get("cancelRequested"):
                        fail_run(run, events, result["error"])
            except Exception as error:
                task["status"] = "failed"
                detail = diagnostic(error)
                add_event(run, events, "step.failed", task, error=detail)
                fail_run(run, events, detail)
            settle(run, events)
        self.store.change(run_id, apply)

    def launch(self, run, task):
        attempt_id = str(uuid4())
        step = step_for(run, task["stepId"])
        try:
            operations, executors = read_catalog(run["workflow"].get("application"))
            operation = operations[task["operationId"]]
            executor = executors[operation["executor"]]
            hyperparameters = step.get("hyperparameters", {})
            derived = step.get("derivedParameters", {})
            check(operation["hyperparameters"], hyperparameters, "hyperparameters")
            check(operation["derivedParameters"], derived, "derived parameters")
            check(operation["inputs"], task["inputs"], "inputs")
            verify_programs(derived, run["directory"])
            output = self.store.directory / "artifacts" / run["id"] / task["id"] / attempt_id
            output.mkdir(parents=True, exist_ok=True)
            pinned, code = snapshot(executor, output)
            request = dict(
                type="execute", runId=run["id"], stepId=step["id"], operationId=operation["id"], executorId=executor["id"],
                executionId=task["id"], attemptId=attempt_id, inputs=task["inputs"], hyperparameters=hyperparameters,
                derivedParameters=derived, operationDirectory=operation["directory"],
                workflowDirectory=run["directory"], outputDirectory=str(output),
            )

            def claim(current, events):
                if not active(current) or current.get("cancelRequested"):
                    return
                claimed = next(item for item in current["executions"] if item["id"] == task["id"])
                claimed.update(status="active", executorId=executor["id"], executorDigest=code,
                               outputContract=operation["outputs"])
                claimed["attempts"].append(attempt_id)
                current["status"] = "running"
                add_event(current, events, "step.dispatched", claimed)

            updated = self.store.change(run["id"], claim)
            if any(attempt_id in item["attempts"] for item in updated["executions"]):
                self.running[task["id"]] = (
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
                    for task in run["executions"]:
                        if len(self.running) >= self.concurrency:
                            break
                        if task["status"] == "ready":
                            self.launch(run, task)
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
