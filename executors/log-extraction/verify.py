"""Verify the Python subset used by log extraction."""
import ast
from pathlib import Path
import sys

MODULE_API = {
    "ast": {"literal_eval"},
    "pandas": {"isna", "notna", "to_datetime", "to_numeric", "NA"},
    "re": {"compile", "escape", "findall", "finditer", "fullmatch", "match", "search", "split", "sub",
           "A", "ASCII", "I", "IGNORECASE", "M", "MULTILINE", "S", "DOTALL"},
}
BUILTINS = {"abs", "all", "any", "bool", "dict", "enumerate", "float", "int", "isinstance", "iter",
            "len", "list", "max", "min", "next", "range", "reversed", "round", "set", "sorted",
            "str", "sum", "tuple", "zip"}
ATTRIBUTES = {"at", "columns", "dt", "empty", "iat", "iloc", "index", "loc", "name",
              "ndim", "shape", "size", "str", "values"}
METHODS = {
    "abs", "all", "any", "append", "astype", "between", "casefold", "contains", "copy", "count", "drop_duplicates",
    "dropna", "endswith", "eq", "extract", "extractall", "extend", "fillna", "find", "findall", "finditer",
    "first", "fullmatch", "ge", "get", "group", "groupby", "groupdict", "groups", "gt", "head",
    "isalnum", "isdigit", "iterrows", "isin", "isna", "item", "items", "join", "keys", "last", "le", "lower",
    "lstrip", "lt", "match", "max", "mean", "median", "min", "ne", "notna", "nunique", "partition",
    "replace", "reset_index", "round", "rsplit", "rstrip", "search", "sort_index", "sort_values",
    "split", "startswith", "strip", "sub", "sum", "tail", "to_dict", "to_list", "tolist",
    "unique", "upper", "value_counts",
}
SYNTAX = (
    ast.Module, ast.Assign, ast.AugAssign, ast.Expr, ast.If, ast.For, ast.Break, ast.Continue, ast.Pass,
    ast.Import, ast.ImportFrom, ast.alias, ast.Name, ast.Constant, ast.List, ast.Tuple, ast.Set, ast.Dict,
    ast.Attribute, ast.Subscript, ast.Slice, ast.Call, ast.keyword, ast.Compare, ast.BinOp, ast.UnaryOp,
    ast.BoolOp, ast.IfExp, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp, ast.comprehension,
    ast.JoinedStr, ast.FormattedValue, ast.Load, ast.Store, ast.operator, ast.unaryop, ast.boolop, ast.cmpop,
)


def verify(source):
    if len(source.encode("utf-8")) > 65536:
        raise ValueError("The extraction program exceeds 64 KiB.")
    tree = ast.parse(source)
    modules = {"pd": "pandas", "ast": "ast", "re": "re"}
    functions = set(BUILTINS)
    imports = set(modules)
    for node in tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                module = node.module if isinstance(node, ast.ImportFrom) else alias.name
                if module not in MODULE_API or getattr(node, "level", 0):
                    raise ValueError(f"Module {module or alias.name!r} requires approval before use.")
                target = alias.asname or alias.name
                if target.startswith("_") or target in BUILTINS | {"df", "RESULT"}:
                    raise ValueError(f"Reserved import name: {target}.")
                if isinstance(node, ast.ImportFrom):
                    if alias.name not in MODULE_API[module]:
                        raise ValueError(f"Unapproved import: {module}.{alias.name}.")
                    if alias.name.islower():
                        functions.add(target)
                else:
                    modules[target] = module
                imports.add(target)
    assigns_result = False
    for node in ast.walk(tree):
        if not isinstance(node, SYNTAX):
            raise ValueError(f"Unsupported Python syntax: {type(node).__name__}.")
        if isinstance(node, (ast.Import, ast.ImportFrom)) and node not in tree.body:
            raise ValueError("Put imports at the top level.")
        if isinstance(node, ast.Name):
            if node.id.startswith("_") and node.id != "_":
                raise ValueError(f"Private name is unavailable: {node.id}.")
            if isinstance(node.ctx, ast.Store):
                assigns_result |= node.id == "RESULT"
                if node.id in imports | BUILTINS:
                    raise ValueError(f"Cannot replace approved name: {node.id}.")
        if isinstance(node, ast.Attribute):
            module = modules.get(node.value.id) if isinstance(node.value, ast.Name) else None
            allowed = MODULE_API[module] if module else ATTRIBUTES | METHODS
            if node.attr not in allowed or isinstance(node.ctx, ast.Store):
                raise ValueError(f"Unapproved attribute: {node.attr}.")
        if isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Store):
            if not isinstance(node.value, ast.Name) or node.value.id in imports | BUILTINS:
                raise ValueError("Assign indexed values only on a named data variable.")
        if isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in functions:
                continue
            if isinstance(node.func, ast.Attribute):
                module = modules.get(node.func.value.id) if isinstance(node.func.value, ast.Name) else None
                if node.func.attr in (MODULE_API[module] if module else METHODS):
                    continue
                raise ValueError(f"Unapproved method call: {node.func.attr}.")
            if isinstance(node.func, ast.Name):
                raise ValueError(f"Unapproved function call: {node.func.id}.")
            raise ValueError("Use a direct call to an approved function or analysis method.")
        if isinstance(node, ast.keyword) and (node.arg is None or node.arg.startswith("_")):
            raise ValueError("Use explicit public keyword arguments.")
    if not assigns_result:
        raise ValueError("Assign an answer to RESULT.")
    return compile(tree, "<log-extraction>", "exec")


if __name__ == "__main__":
    try:
        verify(Path(sys.argv[1]).read_text(encoding="utf-8"))
    except (OSError, SyntaxError, ValueError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
