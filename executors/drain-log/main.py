"""Parse logs with Drain and read the resulting CSV artifacts."""
import ast
from contextlib import redirect_stdout
import csv
from heapq import nlargest
from itertools import chain, islice
import json
from pathlib import Path
import re
import sys

FIELD = re.compile(r"<([A-Za-z][A-Za-z0-9_]*)>")
TEMPLATE_COLUMNS = ["EventId", "EventTemplate", "Occurrences"]
RECORD_COLUMNS = ["EventId", "EventTemplate", "ParameterList"]


def parse_log(request):
    import pandas as pd
    from logparser.Drain import LogParser

    settings = request["hyperparameters"]
    source = Path(request["workflowDirectory"]) / request["inputs"]["file"]
    if not source.is_file():
        raise ValueError("Choose a regular log file.")
    output = Path(request["outputDirectory"])
    format_string = settings["log_format"]
    headers = FIELD.findall(format_string)
    if (not format_string.endswith("<Content>") or len(set(headers)) != len(headers)
            or set(headers) & {"LineId", *RECORD_COLUMNS} or re.search(r"[<>\r\n]", FIELD.sub("", format_string))):
        raise ValueError("Use distinct Drain fields and end the format with <Content>.")
    pieces = FIELD.split(format_string)
    separators = [re.compile(r"\s+".join(re.escape(part) for part in re.split(r" +", piece)))
                  for piece in pieces[0:-1:2]]
    skipped = 0

    def split_record(text):
        prefix = separators[0].match(text)
        if not prefix:
            return None
        offset = prefix.end()
        values = []
        for delimiter in separators[1:]:
            match = delimiter.search(text, offset)
            if not match:
                return None
            values.append(text[offset:match.start()])
            offset = match.end()
        values.append(text[offset:])
        return values

    class Parser(LogParser):
        def load_data(self):
            nonlocal skipped
            records = []
            with source.open(encoding="utf-8", errors="replace") as lines:
                for line in lines:
                    text = line.strip()
                    values = split_record(text) if text else None
                    if values is None:
                        skipped += 1
                    else:
                        records.append(values)
            self.df_log = pd.DataFrame(records, columns=headers)
            self.df_log.insert(0, "LineId", range(1, len(records) + 1))

        def outputResult(self, clusters):
            if not self.df_log.empty:
                super().outputResult(clusters)
                return
            pd.DataFrame(columns=["LineId", *headers, *RECORD_COLUMNS]).to_csv(
                output / f"{source.name}_structured.csv", index=False)
            pd.DataFrame(columns=TEMPLATE_COLUMNS).to_csv(output / f"{source.name}_templates.csv", index=False)

    parser = Parser(log_format=format_string, indir=str(source.parent), outdir=str(output),
                    depth=settings["depth"], st=settings["st"])
    with redirect_stdout(sys.stderr):
        parser.parse(source.name)
    structured = output / f"{source.name}_structured.csv"
    templates = output / f"{source.name}_templates.csv"
    with templates.open(encoding="utf-8", newline="") as file:
        count = sum(1 for _ in csv.DictReader(file))
    return {"structuredFile": str(structured), "templatesFile": str(templates),
            "total_templates_found": count, "total_lines_parsed": len(parser.df_log), "skipped_lines": skipped}


def template_rows(file):
    with Path(file).open(encoding="utf-8", newline="") as source:
        rows = list(csv.DictReader(source))
    for row in rows:
        row["Occurrences"] = int(row["Occurrences"])
    return rows


def context_records(reader, query):
    terms = re.findall(r"\b[\w][\w.:/-]*[\w]\b", query.casefold())
    stop = {"and", "extract", "find", "first", "for", "from", "identify", "line", "log", "message",
            "report", "return", "that", "the", "this", "value", "which", "with"}
    weights = {term: min(len(term), 12) + 12 * any(char.isdigit() for char in term)
               for term in terms if len(term) > 2 and term not in stop}
    head = list(islice(reader, 3))

    def preview(row):
        return {key: value[:320 if key == "Content" else 96] for key, value in row.items()}

    def ranked():
        for index, row in enumerate(chain(head, reader)):
            text = " ".join(value for key, value in row.items() if key not in RECORD_COLUMNS).casefold()
            score = sum(weight for term, weight in weights.items() if term in text)
            if score:
                yield score, -index, preview(row)

    return [preview(row) for row in head], [row for _, _, row in nlargest(8, ranked())]


def execute(request):
    operation = request["operationId"]
    inputs = request["inputs"]
    settings = request["hyperparameters"]
    if operation == "drain-parse-log":
        return parse_log(request)
    if operation == "get-log-templates":
        rows = template_rows(inputs["templatesFile"])
        rows.sort(key=lambda row: row[settings["sort_by"]], reverse=settings["order"] == "desc")
        return {"templates": rows[:settings["limit"]]}
    with Path(inputs["structuredFile"]).open(encoding="utf-8", newline="") as source:
        reader = csv.DictReader(source)
        if operation == "get-log-parameters":
            rows = (row["ParameterList"] for row in reader if row["EventId"] == inputs["event_id"])
            return {"event_id": inputs["event_id"], "parameters": [ast.literal_eval(value) for value in islice(rows, settings["limit"])]}
        columns = reader.fieldnames
        samples, matching = context_records(reader, inputs["query"])
    rows = template_rows(inputs["templatesFile"])
    rows.sort(key=lambda row: row["Occurrences"], reverse=True)
    summary = []
    size = 0
    for row in rows[:settings["limit"]]:
        size += len(json.dumps(row))
        if size > 48000:
            break
        summary.append(row)
    return {"schema": columns, "templates": summary, "templates_truncated": len(summary) < len(rows),
            "sample_records": samples, "matching_records": matching}


if __name__ == "__main__":
    try:
        result = {"type": "result", "status": "succeeded", "outputs": execute(json.loads(sys.stdin.readline()))}
    except (ImportError, OSError, ValueError, KeyError, SyntaxError) as error:
        result = {"type": "result", "status": "failed", "error": {"code": "DRAIN_LOG", "message": str(error)[:1024]}}
    encoded = json.dumps(result, allow_nan=False)
    if len(encoded.encode("utf-8")) > 256 * 1024:
        encoded = json.dumps({"type": "result", "status": "failed", "error": {
            "code": "LOG_RESULT_LIMIT", "message": "Lower the number of templates or parameter sets requested.",
        }})
    print(encoded)
