"""Read portable workflow and catalog contracts."""
import hashlib
import json
import math
import os
import re
from functools import cache
from pathlib import Path

import yaml
from jsonschema import Draft7Validator
from yaml.constructor import ConstructorError

ROOT = Path(os.environ.get("WORKFLOW_ROOT", Path(__file__).resolve().parents[2]))


class WorkflowError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def diagnostic(error):
    return {"code": getattr(error, "code", "INTERNAL"), "message": str(error)}


class Loader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        result = {}
        for key_node, value in node.value:
            key = self.construct_object(key_node, deep=deep)
            if not isinstance(key, str) or key in result:
                raise ConstructorError(None, None, "Use unique string mapping keys.", key_node.start_mark)
            result[key] = self.construct_object(value, deep=deep)
        return result


Loader.yaml_implicit_resolvers = {
    key: [(tag, pattern) for tag, pattern in rules if tag.rsplit(":", 1)[-1] not in
          {"bool", "timestamp", "int", "float", "merge"}]
    for key, rules in Loader.yaml_implicit_resolvers.items()
}
Loader.add_implicit_resolver("tag:yaml.org,2002:bool", re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$"), list("tTfF"))
Loader.add_implicit_resolver("tag:yaml.org,2002:int",
                             re.compile(r"^(?:[-+]?[0-9]+|0x[0-9a-fA-F]+|0o[0-7]+)$"), list("-+0123456789"))
Loader.add_implicit_resolver("tag:yaml.org,2002:float",
                             re.compile(r"^[-+]?(?:[0-9]+\.[0-9]*|\.[0-9]+|[0-9]+)(?:[eE][-+]?[0-9]+)?$"), list("-+.0123456789"))
Loader.add_constructor("tag:yaml.org,2002:int", lambda loader, node:
                       int(node.value, 0) if node.value.startswith(("0o", "0x")) else int(node.value, 10))


def load_yaml(path):
    source = Path(path).read_text(encoding="utf-8")
    if len(source.encode()) > 262144:
        raise WorkflowError("YAML", "YAML exceeds 256 KiB.")
    try:
        for event in yaml.parse(source, Loader=Loader):
            if getattr(event, "anchor", None) or getattr(event, "tag", None):
                raise WorkflowError("YAML", "YAML aliases, anchors, and tags are unsupported.")
            if getattr(event, "version", None) not in (None, (1, 2)):
                raise WorkflowError("YAML", "Use YAML 1.2.")
        return yaml.load(source, Loader=Loader)
    except yaml.YAMLError as exc:
        raise WorkflowError("YAML", str(exc)) from exc


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"), sort_keys=True)


def check_json(value, depth=0):
    if depth > 32:
        raise WorkflowError("SCHEMA", "JSON nesting exceeds 32 levels.")
    if isinstance(value, dict):
        for item in value.values():
            check_json(item, depth + 1)
    elif isinstance(value, list):
        for item in value:
            check_json(item, depth + 1)
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        if not math.isfinite(value) or (int(value) == value and abs(value) > 2**53 - 1):
            raise WorkflowError("SCHEMA", "Use a portable JSON number.")


def check(contract, value, label):
    check_json(value)
    if len(encode(value).encode()) > 262144:
        raise WorkflowError("SCHEMA", "JSON exceeds 256 KiB.")
    issue = next(Draft7Validator(contract).iter_errors(value), None)
    if issue:
        raise WorkflowError("SCHEMA", f"{label}: {issue.message}")


@cache
def schema(name):
    return json.loads((ROOT / "schemas/v2" / f"{name}.schema.json").read_text())


def local_file(directory, name):
    base = Path(directory).resolve()
    path = Path(name)
    if path.is_absolute() or ".." in re.split(r"[/\\]", name):
        raise WorkflowError("FILE_REFERENCE", f"Invalid relative file: {name}")
    resolved = (base / path).resolve()
    if not resolved.is_relative_to(base) or not resolved.is_file():
        raise WorkflowError("FILE_REFERENCE", f"Missing or invalid regular file: {name}")
    return resolved


def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()


def application_operations(application):
    directory = ROOT.resolve() / "applications" / application
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,79}", application) or not directory.is_dir() or directory.is_symlink():
        raise WorkflowError("APPLICATION", f"Unknown or invalid application: {application}")
    operations = directory / "operations"
    if operations.is_symlink() or (operations.exists() and not operations.is_dir()):
        raise WorkflowError("APPLICATION", f"Invalid operation directory for application: {application}")
    return operations


def read_catalog(application=None):
    base = Path(os.environ.get("WORKFLOW_CATALOG", ROOT)).resolve()
    categories = {}
    for kind in ("operation", "executor"):
        entries = {}
        directories = sorted((base / f"{kind}s").iterdir())
        if kind == "operation" and application is not None:
            local = application_operations(application)
            if local.exists():
                directories.extend(sorted(local.iterdir()))
        for directory in directories:
            if not directory.is_dir() or directory.is_symlink() or directory.name.startswith("."):
                continue
            item = load_yaml(local_file(directory, f"{kind}.yaml"))
            check(schema(kind), item, kind)
            if item["id"] in entries:
                raise WorkflowError("CATALOG_DUPLICATE", f"Duplicate {kind} ID: {item['id']}")
            entries[item["id"]] = {**item, "directory": str(directory)}
        categories[kind] = entries
    for executor in categories["executor"].values():
        entry = local_file(executor["directory"], executor["entry"])
        if executor["runtime"] == "native" and not os.access(entry, os.X_OK):
            raise WorkflowError("EXECUTOR_ENTRY", f"Native entry is not executable: {entry}")
        verifier = executor.get("programVerifier")
        if verifier and (executor["runtime"] != "python" or verifier not in executor.get("files", [])):
            raise WorkflowError("EXECUTOR_ENTRY", "Declare the Python program verifier in executor files.")
        for file in executor.get("files", []):
            local_file(executor["directory"], file)
    for operation in categories["operation"].values():
        if operation["executor"] not in categories["executor"]:
            raise WorkflowError("CATALOG_REFERENCE", f"Missing executor: {operation['executor']}")
        for key in ("inputs", "outputs", "hyperparameters", "derivedParameters"):
            if operation[key].get("type") != "object":
                raise WorkflowError("CATALOG_CONTRACT", "Expected an object schema.")
            Draft7Validator.check_schema(operation[key])
    return categories["operation"], categories["executor"]


def pointer(value, path):
    for token in path.split("/")[1:]:
        token = token.replace("~1", "/").replace("~0", "~")
        if isinstance(value, list) and re.fullmatch("0|[1-9][0-9]*", token) and int(token) < len(value):
            value = value[int(token)]
        elif isinstance(value, dict) and token in value:
            value = value[token]
        else:
            raise WorkflowError("OUTPUT_LINK", f"Output has no value at {path}")
    return value


def bind(bindings, **data):
    values = {}
    for key, binding in bindings.items():
        source, value = next(iter(binding.items()))
        if source == "value":
            values[key] = value
        elif source in data:
            values[key] = pointer(data[source], value)
        else:
            raise WorkflowError("INPUT_BINDING", f"Unavailable binding source: {source}")
    return values


def verify_programs(parameters, directory):
    for value in parameters.values():
        if isinstance(value, dict) and value.get("kind") == "python-program":
            if not isinstance(value.get("path"), str) or not isinstance(value.get("digest"), str) or (
                digest(local_file(directory, value["path"]).read_bytes()) != value["digest"]
            ):
                raise WorkflowError("PROGRAM_DIGEST", "The prepared Python program differs from its reference.")


def inspect(path):
    document = load_yaml(path)
    if not isinstance(document, dict) or document.get("schemaVersion") != 2:
        raise WorkflowError("WORKFLOW_VERSION", "Use workflow YAML v2. Open v1 workflows with the v1 checkout.")
    check(schema("workflow"), document, "workflow")
    document.pop("layout", None)
    operations, _ = read_catalog(document.get("application"))
    steps = {step["id"]: step for step in document["workflow"]}
    if len(steps) != len(document["workflow"]):
        raise WorkflowError("STEP_DUPLICATE", "Duplicate step ID.")
    entry = steps.get(document["entry"])
    if entry is None or "join" in entry:
        raise WorkflowError("ENTRY", "The entry must name a step without a join.")
    if document["inputs"].get("type") != "object":
        raise WorkflowError("WORKFLOW_INPUT", "Declare an object input schema.")
    Draft7Validator.check_schema(document["inputs"])
    if any(not ({"value", "workflowInput"} & binding.keys()) for binding in entry.get("inputs", {}).values()):
        raise WorkflowError("INPUT_BINDING", "The entry can use literals and workflow inputs.")
    for key in document.get("hyperparameters", {}).get("limits", {}).get("operations", {}):
        if key not in operations:
            raise WorkflowError("LIMIT_OPERATION", f"Unknown operation in execution limits: {key}")
    for step in steps.values():
        operation = operations.get(step["operation"])
        if operation is None:
            raise WorkflowError("UNKNOWN_OPERATION", f"Unknown operation: {step['operation']}")
        parameters = step.get("derivedParameters", {})
        if document["kind"] == "resolved":
            check(operation["hyperparameters"], step.get("hyperparameters", {}), "hyperparameters")
            check(operation["derivedParameters"], parameters, "derived parameters")
            verify_programs(parameters, Path(path).parent)
        else:
            declared = operation["derivedParameters"].get("properties", {})
            for key, recipe in parameters.items():
                if key not in declared or not isinstance(recipe, dict) or len(recipe) != 1 or (
                    "value" not in recipe and not any(isinstance(recipe.get(name), str) for name in ("generatePython", "generateText"))
                ):
                    raise WorkflowError("DERIVED_PARAMETER", f"Invalid recipe for {step['id']}/{key}")
        for route in step.get("transitions", []):
            target = steps.get(route["to"])
            if target is None or ("join" in target) != ("joinKey" in route) or (route.get("otherwise") and "when" in route):
                raise WorkflowError("TRANSITION", f"Invalid route from {step['id']} to {route['to']}")
            if "join" in target and not set(route["inputs"]).issubset(target["join"]["required"]):
                raise WorkflowError("JOIN_INPUT", f"Unknown join input on route to {target['id']}")
            links = [*route["inputs"].values(), route.get("joinKey", {})]
            if "each" not in route and any("item" in binding for binding in links):
                raise WorkflowError("INPUT_BINDING", "An item binding requires fan-out.")
    return document
