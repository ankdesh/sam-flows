"""Command line for the standalone Python orchestrator."""
import argparse
import asyncio
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import signal
import sys

from .contracts import WorkflowError, diagnostic, inspect, read_catalog
from .engine import Engine, active
from .store import Store


@contextmanager
def scheduler_lock(directory):
    with (directory / "scheduler.lock").open("a") as file:
        try:
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
        else:
            yield True


def parser():
    cli = argparse.ArgumentParser(prog="sam-flows")
    commands = cli.add_subparsers(dest="action", required=True)
    commands.add_parser("catalog").add_argument("--application")
    commands.add_parser("serve")
    for name in ("validate", "run"):
        sub = commands.add_parser(name)
        sub.add_argument("file", type=Path)
        if name == "run":
            sub.add_argument("--inputs", type=Path)
            sub.add_argument("--queue", action="store_true")
    for name in ("status", "events", "resume", "retry", "cancel", "abandon"):
        sub = commands.add_parser(name)
        sub.add_argument("run")
        if name == "retry":
            sub.add_argument("--execution", required=True)
            sub.add_argument("--acknowledge", action="store_true", required=True)
    return cli


async def command(args):
    if args.action == "catalog":
        operations, executors = read_catalog(args.application)
        return {"operations": list(operations.values()), "executors": list(executors.values())}, 0
    if args.action == "validate":
        return {"valid": True, "kind": inspect(args.file)["kind"]}, 0
    store = Store(os.environ.get("WORKFLOW_STATE", ".workflow-state/v2-python"))
    engine = Engine(store)
    stopped = asyncio.Event()
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(signum, stopped.set)
    try:
        if args.action == "serve":
            with scheduler_lock(store.directory) as acquired:
                if not acquired:
                    raise WorkflowError("SCHEDULER_LOCK", "A scheduler already owns this state directory.")
                engine.recover()
                await engine.drive(stopped=stopped)
                return {"stopped": True}, 0
        if args.action == "status":
            return store.get(args.run), 0
        if args.action == "events":
            return store.events(args.run), 0
        if args.action == "cancel":
            return engine.cancel(args.run), 0
        if args.action == "abandon":
            return engine.abandon(args.run), 0
        if args.action == "run":
            file = args.file.resolve()
            inputs = json.loads(args.inputs.read_text()) if args.inputs else {}
            run = engine.admit(inspect(file), inputs, file)
            if args.queue:
                return run, 0
            run_id = run["id"]
        else:
            run_id = args.run
            if args.action == "retry":
                engine.retry(run_id, args.execution)
        while not stopped.is_set():
            run = store.get(run_id)
            if not active(run):
                return run, 0 if run["status"] == "succeeded" else 1
            with scheduler_lock(store.directory) as acquired:
                if acquired:
                    engine.recover()
                    await engine.drive(run_id, stopped)
            if not acquired:
                await asyncio.sleep(0.08)
        return store.get(run_id), 130
    finally:
        store.db.close()


def main():
    try:
        value, code = asyncio.run(command(parser().parse_args()))
        print(json.dumps(value, allow_nan=False))
        return code
    except Exception as error:
        print(json.dumps({"error": diagnostic(error)}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
