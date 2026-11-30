"""Start and track the local Sam-flows services."""

import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
from tempfile import mkdtemp
import time
import tomllib
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener

ROOT = Path(__file__).resolve().parents[1]
LAUNCHER_CONFIG = ROOT / "config/serve-all.toml"
SERVICE_CONFIG = ROOT / "config/services.json"
SECTIONS = {"editor": "workflow_editor", "assistant": "ai_assistant"}
PATH_FIELDS = {"workspace", "state", "dsh_product", "dsh_home"}
ADDRESS = "127.0.0.1"
HTTP = build_opener(ProxyHandler({}))


def validate_keys(value, allowed, label):
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be a table.")
    if unknown := value.keys() - allowed:
        raise ValueError(f"Unknown {label} settings: {', '.join(sorted(unknown))}.")


def local_path(value, parent):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Specify a non-empty path.")
    return (parent / Path(value).expanduser()).resolve()


def local_host(value):
    if value not in ("localhost", ADDRESS):
        raise ValueError("Use a local listener host: 127.0.0.1 or localhost.")
    return ADDRESS


def port(value):
    if type(value) is not int or not 1 <= value <= 65535:
        raise ValueError("A listener port must be an integer from 1 to 65535.")
    return value


def merge_services(path, services):
    config = json.loads(path.read_text())
    validate_keys(config, {"schema_version", *SECTIONS.values()}, "service configuration")
    if type(config.get("schema_version")) is not int or config["schema_version"] != 1:
        raise ValueError("Use service configuration schema_version 1.")
    for name, section in SECTIONS.items():
        settings = config.get(section, {})
        validate_keys(settings, {"service", *PATH_FIELDS}, section)
        base = services.setdefault(name, {"service": {}})
        if "service" in settings:
            listener = settings["service"]
            validate_keys(listener, {"scheme", "host", "port"}, f"{section}.service")
            if "scheme" in listener and listener["scheme"] != "http":
                raise ValueError("The local services use HTTP.")
            if "host" in listener:
                base["service"]["host"] = local_host(listener["host"])
            if "port" in listener:
                base["service"]["port"] = port(listener["port"])
        for key in PATH_FIELDS.intersection(settings):
            value = settings[key]
            base[key] = None if key == "dsh_product" and value is None else str(local_path(value, path.parent))


def selected_services(value):
    if isinstance(value, str):
        value = [name.strip() for name in value.split(",")]
    if value == ["all"]:
        return list(SECTIONS)
    if not isinstance(value, list) or not value or any(not isinstance(name, str) or name not in SECTIONS for name in value):
        raise ValueError("Choose editor, assistant, or all.")
    return list(dict.fromkeys(value))


def port_range(value):
    if value is None:
        return None
    if isinstance(value, str):
        try:
            first, last = (port(int(part)) for part in value.split("-"))
            if first <= last:
                return range(first, last + 1)
        except ValueError:
            pass
    raise ValueError("Use an ascending port range such as 5174-5190.")


def options(args, launcher, launcher_path, config_path):
    services = {}
    merge_services(SERVICE_CONFIG, services)
    if config_path != SERVICE_CONFIG:
        merge_services(config_path, services)
    requested = selected_services(args.services if args.services is not None else launcher.get("services", ["editor"]))
    overrides = dict(launcher.get("ports", {}))
    for name in SECTIONS:
        if (value := getattr(args, name + "_port")) is not None:
            overrides[name] = value
    fixed = {name: port(value) for name, value in overrides.items() if name in requested}
    for name in requested:
        settings = services[name]
        if (host := args.host if args.host is not None else launcher.get("host")) is not None:
            settings["service"]["host"] = local_host(host)
    if args.workspace is not None:
        services["editor"]["workspace"] = str(local_path(args.workspace, Path.cwd()))
    elif "workspace" in launcher:
        services["editor"]["workspace"] = str(local_path(launcher["workspace"], launcher_path.parent))
    candidates = port_range(args.port_range if args.port_range is not None else launcher.get("port_range"))
    return {name: services[name] for name in requested}, fixed, candidates


def available(host, value):
    with socket.socket() as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind((host, value))
        except OSError:
            return False
    return True


def assign_ports(services, fixed, candidates):
    pinned = {name: fixed[name] for name in services if name in fixed}
    if candidates is None:
        pinned.update({name: settings["service"]["port"] for name, settings in services.items() if name not in pinned})
    if len(set(pinned.values())) != len(pinned):
        raise ValueError("Each service needs its own port.")
    used = set(pinned.values())
    for name, settings in services.items():
        listener = settings["service"]
        if name in pinned:
            choice = pinned[name]
            if not available(listener["host"], choice):
                raise ValueError(f"{name} port {choice} is unavailable.")
        else:
            choice = next((number for number in candidates if number not in used and available(listener["host"], number)), None)
            if choice is None:
                raise ValueError(f"No available port in the range for {name}.")
        used.add(choice)
        listener["port"] = choice


def process_identity(pid):
    try:
        fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
        return (int(fields[2]), fields[19]) if fields[0] != "Z" else None
    except (OSError, ValueError, IndexError):
        return None


def group_members(group):
    members = {}
    for entry in Path("/proc").iterdir():
        if entry.name.isdigit() and (identity := process_identity(entry.name)) and identity[0] == group:
            members[entry.name] = identity[1]
    return members


def is_tracked(record):
    return record["boot"] == BOOT and any(
        process_identity(pid) == (record["group"], stamp) for pid, stamp in record["members"].items()
    )


def stop(records):
    for record in reversed(records):
        if not is_tracked(record):
            continue
        group = record["group"]
        current = {**record, "members": group_members(group)}
        if not is_tracked(record):
            continue
        try:
            os.killpg(group, signal.SIGTERM)
            deadline = time.monotonic() + 8
            while is_tracked(current) and time.monotonic() < deadline:
                time.sleep(0.1)
            if is_tracked(current):
                os.killpg(group, signal.SIGKILL)
        except ProcessLookupError:
            pass
        print(f"Stopped {record['name']}.")


def write_json(path, value):
    temporary = path.with_suffix(".new")
    temporary.write_text(json.dumps(value, indent=2) + "\n")
    temporary.replace(path)


def url_for(section):
    listener = section["service"]
    return f"http://{listener['host']}:{listener['port']}"


def ready(record):
    endpoint = "/api/workflow-editor/v1/assistant/integration-metadata" if record["name"] == "editor" else "/"
    try:
        with HTTP.open(record["url"] + endpoint, timeout=1) as response:
            return record["name"] != "editor" or json.load(response).get("service_kind") == "sam-flows"
    except (URLError, OSError, ValueError, AttributeError):
        return False


def launch_targets(services):
    node = shutil.which("node")
    if node is None:
        raise ValueError("Install Node.js 24.9 or later.")
    for name, settings in services.items():
        product_setting = settings.get("dsh_product") or os.environ.get("WORKFLOW_EDITOR_DSH_PRODUCT")
        product = Path(product_setting).expanduser().resolve() if product_setting else None
        if product or name == "assistant":
            product = product or ROOT
            for file in ("scripts/launch.mjs", "node_modules/@ankdesh/dsh/lib/bin.js"):
                if not (product / file).is_file():
                    raise ValueError(f"{name} needs a prepared DSH product at {product}. Set dsh_product in services.json.")
        if name == "editor":
            for file in ("lib/editor/server.js", "editor-dist/index.html"):
                if not (ROOT / file).is_file():
                    raise ValueError("Run scripts/setup-all.sh before starting the editor.")
        yield name, (node, product)


def command_for(name, settings, node, product):
    env = {**os.environ, "WORKFLOW_DSH_HOME": settings["dsh_home"]}
    listener = settings["service"]
    if name == "editor":
        env.update(WORKFLOW_EDITOR_PORT=str(listener["port"]), WORKFLOW_EDITOR_WORKSPACE=settings["workspace"],
                   WORKFLOW_EDITOR_STATE=settings["state"], WORKFLOW_STATE=str(Path(settings["state"]) / "runs"))
        if product:
            env["WORKFLOW_EDITOR_DSH_PRODUCT"] = str(product)
        return ROOT, [node, "lib/editor/server.js"], env
    env.update(WORKFLOW_WORKSPACE=settings["workspace"], WORKFLOW_STATE=settings["state"])
    return product, [node, "scripts/launch.mjs", "workflow-author", "--host", listener["host"],
                     "--port", str(listener["port"]), "--no-open"], env


def start(services, targets, state, record_path):
    run = Path(mkdtemp(prefix="run-", dir=state))
    snapshot = {}
    for name, settings in services.items():
        _, product = targets[name]
        snapshot[SECTIONS[name]] = {**settings, "dsh_product": str(product) if product else None}
    write_json(run / "services.json", {"schema_version": 1, **snapshot})
    records = []
    children = []
    try:
        for name, settings in services.items():
            cwd, command, env = command_for(name, settings, *targets[name])
            log = run / f"{name}.log"
            with log.open("w") as output:
                child = subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                         stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
            children.append(child)
            record = {"name": name, "url": url_for(services[name]), "log": str(log), "group": child.pid,
                      "boot": BOOT, "members": group_members(child.pid)}
            records.append(record)
            write_json(record_path, records)
            deadline = time.monotonic() + 45
            while child.poll() is None and time.monotonic() < deadline:
                record["members"].update(group_members(child.pid))
                if ready(record) and child.poll() is None:
                    break
                time.sleep(0.15)
            else:
                raise RuntimeError(f"{name} did not start. See {log}.")
            write_json(record_path, records)
        print("\n".join(f"{record['name']}: {record['url']}" for record in records))
        print(f"Configuration and logs: {run}")
    except BaseException:
        stop(records)
        for child in children:
            child.wait(timeout=10)
        write_json(record_path, [])
        raise


@contextmanager
def locked(state, shared):
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (state / "launcher.lock").open("a") as guard:
        fcntl.flock(guard, fcntl.LOCK_SH if shared else fcntl.LOCK_EX)
        yield


def main():
    parser = argparse.ArgumentParser(description="Start and track the local Sam-flows services. CLI options override TOML and JSON.")
    parser.add_argument("command", choices=("start", "stop", "restart", "status"))
    parser.add_argument("--launcher-config", help="Launcher TOML path. Default: config/serve-all.toml.")
    parser.add_argument("--service-config", help="Shared service JSON path. Default: config/services.json.")
    parser.add_argument("--services", help="Comma-separated service IDs: editor, assistant, or all. Default: editor.")
    parser.add_argument("--port-range", metavar="START-END")
    parser.add_argument("--editor-port", type=int)
    parser.add_argument("--assistant-port", type=int)
    parser.add_argument("--host")
    parser.add_argument("--workspace", help="Workflow editor workspace directory.")
    parser.add_argument("--dry-run", action="store_true", help="Show the start plan and check ports.")
    args = parser.parse_args()
    if args.dry_run and args.command != "start":
        parser.error("--dry-run is available with start.")
    launcher_path = local_path(args.launcher_config, Path.cwd()) if args.launcher_config else LAUNCHER_CONFIG
    launcher = tomllib.loads(launcher_path.read_text())
    validate_keys(launcher, {"services", "service_config", "launcher_state", "port_range", "ports", "host", "workspace"}, "launcher")
    validate_keys(launcher.get("ports", {}), set(SECTIONS), "ports")
    state = local_path(launcher.get("launcher_state", str(ROOT / ".workflow-state/serve-all")), launcher_path.parent)
    record_path = state / "processes.json"
    launch = args.command in ("start", "restart")
    if launch:
        config_path = SERVICE_CONFIG
        if args.service_config is not None:
            config_path = local_path(args.service_config, Path.cwd())
        elif "service_config" in launcher:
            config_path = local_path(launcher["service_config"], launcher_path.parent)
        services, fixed, candidates = options(args, launcher, launcher_path, config_path)
        if args.dry_run:
            assign_ports(services, fixed, candidates)
            for name, section in services.items():
                print(f"{name}: {url_for(section)} (workspace {section['workspace']})")
            return 0
        targets = dict(launch_targets(services))
    if args.command == "status" and not record_path.exists():
        print("No recorded services.")
        return 1
    with locked(state, args.command == "status"):
        records = json.loads(record_path.read_text()) if record_path.exists() else []
        if args.command == "status":
            if not records:
                print("No recorded services.")
                return 1
            healthy = True
            for record in records:
                status = "stopped" if not is_tracked(record) else "ready" if ready(record) else "unhealthy"
                print(f"{record['name']}: {status} {record['url']}\n  Log: {record['log']}")
                healthy &= status == "ready"
            return 0 if healthy else 1
        if args.command == "start" and any(is_tracked(record) for record in records):
            raise ValueError("Services are already running. Use status, stop, or restart.")
        if args.command in ("stop", "restart"):
            stop(records)
            write_json(record_path, [])
        if launch:
            assign_ports(services, fixed, candidates)
            start(services, targets, state, record_path)
    return 0


def interrupt(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    BOOT = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    signal.signal(signal.SIGTERM, interrupt)
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
