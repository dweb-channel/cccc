#!/usr/bin/env python3
"""Run one fresh, instrumented repository task against a tool-free model."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from backend import BackendError, CommandBackend
from workspace import RequestError, Workspace, digest, write_spec

PROTOCOL = """You are editing a repository. The task and authorized write paths are supplied in JSON. Each request contains the previous visible operations in this session. Respond with one JSON object {"actions":[...]} and no commentary outside it. You may batch up to eight operations. Use only repository-relative paths.
The available operations are:
{"op":"list","glob":"*","offset":0,"limit":32} returns regular-file names. Glob patterns include directory separators. Page with offset.
{"op":"search","text":"literal","glob":"*","offset":0,"limit":20} returns case-sensitive matching lines and file paths. Results are paged and long lines are excerpted.
{"op":"read","path":"file","start":1,"end":100} returns the inclusive lines requested (up to 240). Responses identify any clipping.
{"op":"replace","path":"file","old":"unique exact text","new":"replacement"} edits the file when old occurs exactly once.
{"op":"write","path":"file","content":"entire file"} creates or replaces an authorized regular file.
{"op":"finish"} ends the task. If combined with other operations, finish must be last.
Return actual edits using replace or write. There is no shell. Use the paths returned by the repository operations. If a result says the response budget was reached, issue a smaller read or request the remaining page."""
ROUND_RESPONSE_BUDGET = 50_000


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def file_json(path, value):
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )


def load_context(path):
    text = path.read_text(encoding="utf-8")
    try:
        record = json.loads(text)
    except ValueError:
        return {"text": text, "injected": [], "listed": []}
    if isinstance(record, str):
        return {"text": record, "injected": [], "listed": []}
    if not isinstance(record, dict) or not isinstance(record.get("text"), str):
        raise ValueError("context JSON must contain a text string")
    for key in ("injected", "listed"):
        if not isinstance(record.get(key, []), list):
            raise ValueError("context attribution must be arrays")
    return record


def attribution(context, workspace):
    audit = {"injected": [], "listed": []}
    for kind in audit:
        for value in context.get(kind, []):
            entry = dict(value) if isinstance(value, dict) else {"path": value}
            path = entry.get("path")
            if not isinstance(path, str):
                raise ValueError("Context attribution must include a path")
            if kind == "listed":
                label = entry.get("label", path)
                entry["literal_in_prompt"] = (
                    isinstance(label, str) and label in context["text"]
                )
            else:
                try:
                    src = workspace.get(path)
                except RequestError:
                    entry["verification"] = "source_unavailable"
                else:
                    lines = src.splitlines(keepends=True)
                    start = entry.get("start_line", 1)
                    end = entry.get("end_line", len(lines))
                    if (
                        type(start) is not int
                        or type(end) is not int
                        or not (1 <= start <= end <= len(lines))
                    ):
                        entry["verification"] = "invalid_source_range"
                    else:
                        excerpt = "".join(lines[start - 1 : end]).rstrip("\r\n")
                        entry["verification"] = (
                            "exact"
                            if excerpt and excerpt in context["text"]
                            else "not_exact"
                        )
            audit[kind].append(entry)
    return audit


def parse_actions(text):
    value = text.strip()
    if value.startswith("\x60\x60\x60") and value.endswith("\x60\x60\x60"):
        _, separator, body = value.partition("\n")
        if separator:
            value = body[:-3].strip()
    try:
        record = json.loads(value)
    except ValueError:
        raise RequestError('Use valid JSON {"actions":[...]}') from None
    actions = record.get("actions") if isinstance(record, dict) else None
    if (
        not isinstance(actions, list)
        or not 1 <= len(actions) <= 8
        or any(not isinstance(x, dict) for x in actions)
    ):
        raise RequestError("Expected 1–8 action objects")
    if any(a.get("op") == "finish" for a in actions[:-1]):
        raise RequestError("finish must be last in its batch")
    return actions


class Ledger:
    def __init__(self, out):
        self.out = out
        self.trace = (out / "trace.jsonl").open("x", encoding="utf-8")
        self.opened, self.listed, self.matched = set(), set(), set()
        self.attempted_reads, self.writes = set(), set()
        self.models = set()

    def append(self, event, **fields):
        print(compact({"event": event, **fields}), file=self.trace, flush=True)

    def delivered(self, outputs):
        for item in outputs:
            result = item.get("result", {})
            if "path" in result and "text" in result and result["text"]:
                self.opened.add(result["path"])
            self.listed.update(result.get("paths", []))
            self.matched.update(row["path"] for row in result.get("matches", []))


def run_trial(
    workspace, context, task, out, backend, model, turns=12, context_limit=550_000
):
    ledger = Ledger(out)
    audit_context = attribution(context, workspace)
    system = PROTOCOL + ("\n\n" + context["text"] if context["text"] else "")
    history, pending = [], []
    status, detail = "turn_limit", None
    ledger.append(
        "start",
        head=workspace.head,
        model_requested=model,
        task_sha256=digest(task.encode()),
        system_sha256=digest(system.encode()),
        context_attribution=audit_context,
        allowed_writes=workspace.allowed,
        turn_limit=turns,
        max_prompt_chars=context_limit,
    )
    count = 0
    try:
        for turn in range(1, turns + 1):
            # The outer API has no tools, session history, filesystem or Git metadata.
            # Recorded history consists only of the previous model's visible actions and
            # the exact tool responses returned by this host.
            message = compact(
                {
                    "task": task,
                    "write_paths": workspace.allowed,
                    "turn": turn,
                    "turn_limit": turns,
                    "history": history,
                }
            )
            if len(system) + len(message) > context_limit:
                status = "context_limit"
                break
            count = turn
            ledger.append("model_request", turn=turn, system=system, prompt=message)
            try:
                reply = backend.generate(system, message)
            except BackendError as exc:
                status, detail = "provider_error", str(exc)
                ledger.append("provider_error", turn=turn, reason=detail)
                break
            # A completed provider response confirms it received this pending input.
            ledger.delivered(pending)
            pending = []
            ledger.models.update(reply.models)
            ledger.append(
                "model_response",
                turn=turn,
                text=reply.text,
                models=reply.models,
                usage=reply.usage,
            )
            try:
                actions = parse_actions(reply.text)
            except RequestError as exc:
                item = {"error": str(exc)}
                ledger.append("protocol_error", turn=turn, **item)
                history.append({"previous_response": reply.text, "error": str(exc)})
                continue
            outputs, used = [], 0
            for index, action in enumerate(actions):
                op = action.get("op")
                if op == "read" and isinstance(action.get("path"), str):
                    ledger.attempted_reads.add(action["path"])
                try:
                    if used >= ROUND_RESPONSE_BUDGET and op in (
                        "read",
                        "search",
                        "list",
                    ):
                        raise RequestError(
                            "Round response budget reached. Repeat this operation next turn."
                        )
                    result = workspace.apply(action)
                    if op in ("write", "replace"):
                        ledger.writes.add(result["path"])
                    if (
                        op in ("read", "search", "list")
                        and used + len(compact(result)) > ROUND_RESPONSE_BUDGET
                    ):
                        raise RequestError(
                            "Round response budget reached. Repeat a smaller operation next turn."
                        )
                    item = {"op": op, "result": result}
                except RequestError as exc:
                    item = {"op": op, "error": str(exc)}
                except (OSError, UnicodeError):
                    item = {"op": op, "error": "File operation failed"}
                ledger.append(
                    "tool_action",
                    turn=turn,
                    index=index,
                    requested=action,
                    seen_next_turn=item,
                )
                used += len(compact(item))
                outputs.append(item)
            if actions[-1].get("op") == "finish" and "error" not in outputs[-1]:
                status = "finished"
                break
            history.append({"actions": actions, "results": outputs})
            pending = outputs
        changed = workspace.changes()
        if status == "finished" and not changed:
            status = "no_change"
        result = {
            "status": status,
            "detail": detail,
            "rounds": count,
            "head": workspace.head,
            "model_requested": model,
            "models_reported": sorted(ledger.models),
            "changed_files": changed,
            "successful_writes": sorted(ledger.writes),
            "read_requests": sorted(ledger.attempted_reads),
            "opened": sorted(ledger.opened),
            "content_matched": sorted(ledger.matched),
            "listed": sorted(ledger.listed),
            "prompt_context": audit_context,
        }
        ledger.append("end", **result)
        file_json(out / "summary.json", result)
        return result
    finally:
        ledger.trace.close()


def cli():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("checkout", "task-file", "context-file", "out"):
        parser.add_argument("--" + flag, type=Path, required=True)
    parser.add_argument(
        "--allowed-writes",
        required=True,
        help="JSON array/object, or path to a JSON file",
    )
    parser.add_argument("--model", required=True)
    parser.add_argument("--turns", type=int, default=12)
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--max-context-chars", type=int, default=550_000)
    parser.add_argument("--effort", choices=("low", "medium", "high"))
    parser.add_argument(
        "--adapter-executable",
        type=Path,
        help="Trusted host binary: reads {model,system,prompt}; returns {model,text,usage} as JSON",
    )
    args = parser.parse_args()
    if not (
        1 <= args.turns <= 40
        and 1 <= args.timeout <= 600
        and 1_000 <= args.max_context_chars <= 4_000_000
    ):
        parser.error("Invalid turn, time or context limit")
    try:
        if args.allowed_writes.lstrip().startswith(("[", "{")):
            writes = json.loads(args.allowed_writes)
        else:
            writes = json.loads(Path(args.allowed_writes).read_text())
        root, out = args.checkout.resolve(strict=True), args.out.resolve()
        if out == root or root in out.parents or out in root.parents:
            raise ValueError("Output directory and checkout must be separate")
        if out.is_dir() and any(out.iterdir()):
            raise ValueError("Output directory must be fresh")
        task = args.task_file.read_text(encoding="utf-8")
        context = load_context(args.context_file)
        ws = Workspace(root, write_spec(writes))
        backend = CommandBackend(
            args.model, args.timeout, args.adapter_executable, args.effort
        )
        out.mkdir(parents=True, mode=0o700, exist_ok=True)
        result = run_trial(
            ws,
            context,
            task,
            out,
            backend,
            args.model,
            turns=args.turns,
            context_limit=args.max_context_chars,
        )
        print(
            compact(
                {
                    "status": result["status"],
                    "rounds": result["rounds"],
                    "changed_files": result["changed_files"],
                    "detail": result["detail"],
                }
            )
        )
        if result["status"] == "finished":
            return 0
        return 4 if result["status"] == "provider_error" else 3
    except (ValueError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    sys.exit(cli())
