"""Run executor processes with the shared line-delimited JSON protocol."""
import asyncio
import json
import os
import signal
import sys
from pathlib import Path

from .contracts import check, digest, encode, local_file, pointer, schema
from .providers import generate


def failure(code, message, status="failed"):
    return {"type": "result", "status": status, "error": {"code": code, "message": message}}


def snapshot(executor, output):
    directory = Path(output) / ".executor"
    entries = []
    for name in [executor["entry"], *dict.fromkeys(executor.get("files", []))]:
        source = local_file(executor["directory"], name)
        target = directory / name
        data = source.read_bytes()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        target.chmod(source.stat().st_mode & 0o777)
        entries.append(name + "\0" + digest(data))
    return {**executor, "directory": str(directory)}, digest("\n".join(entries).encode())


async def dispatch(executor, request, timeout_ms):
    check(schema("request"), request, "worker request")
    entry = str(local_file(executor["directory"], executor["entry"]))
    if executor["runtime"] == "python":
        command = [os.environ.get("WORKFLOW_PYTHON", sys.executable), entry]
    elif executor["runtime"] == "node":
        command = [os.environ.get("WORKFLOW_NODE", "node"), entry]
    else:
        arguments = [pointer(request, path) for path in executor.get("arguments", [])]
        if not all(type(value) in (str, int, float, bool) for value in arguments):
            return failure("WORKER", "Use scalar native arguments.")
        command = [entry, *(encode(value) if not isinstance(value, str) else value for value in arguments)]
    environment = {key: os.environ[key] for key in ("PATH", "LANG", "LC_ALL", "TZ", "TMPDIR", "SYSTEMROOT") if key in os.environ}
    child = await asyncio.create_subprocess_exec(
        *command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        cwd=request["outputDirectory"], env=environment, start_new_session=True, limit=262145,
    )

    async def drain_errors():
        output = b""
        while chunk := await child.stderr.read(4096):
            output = (output + chunk)[-4096:]
        return output.decode(errors="replace").strip()

    async def send(message):
        child.stdin.write((encode(message) + "\n").encode())
        await child.stdin.drain()

    def kill_group(signum):
        try:
            os.killpg(child.pid, signum)
        except ProcessLookupError:
            pass

    stderr = asyncio.create_task(drain_errors())
    result = None
    try:
        async with asyncio.timeout(timeout_ms / 1000):
            if executor["runtime"] != "native" or not executor.get("arguments"):
                await send(request)
            if not executor.get("model"):
                child.stdin.close()
            while line := await child.stdout.readline():
                message = json.loads(line)
                if result is not None:
                    raise ValueError("Unexpected worker output.")
                if message.get("type") == "model.request":
                    if not executor.get("model") or not isinstance(message.get("prompt"), str):
                        raise ValueError("Invalid model request.")
                    try:
                        text = await asyncio.to_thread(generate, message["prompt"])
                        await send({"type": "model.result", "text": text})
                    except Exception as error:
                        await send({"type": "model.result", "error": str(error)})
                else:
                    check(schema("result"), message, "worker result")
                    result = message
                    child.stdin.close()
            if await child.wait() != 0 or result is None:
                return failure("WORKER", await stderr or "Worker exited without a valid result.")
            return result
    except TimeoutError:
        return failure("TIMEOUT", "The attempt exceeded its deadline.", "interrupted")
    except asyncio.CancelledError:
        return failure("CANCELLED", "Worker was stopped.", "cancelled")
    except Exception as error:
        return failure("WORKER", str(error))
    finally:
        child.stdin.close()
        if child.returncode is None:
            kill_group(signal.SIGTERM)
            try:
                await asyncio.wait_for(child.wait(), 0.25)
            except TimeoutError:
                kill_group(signal.SIGKILL)
                await child.wait()
        if not stderr.done():
            stderr.cancel()
