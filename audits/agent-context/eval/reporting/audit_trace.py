"""Audit what a model could see in each recorded request, independently of the runner summary."""

from __future__ import annotations

from collections import Counter, defaultdict
import json
import re
from pathlib import PurePosixPath

from frozen import FrozenWorkspace, RequestError, load, path_name, sha
from run import PROTOCOL, ROUND_RESPONSE_BUDGET, compact, parse_actions

HISTORY_RANGES = {"archive": (939, 945), "membership": (231, 238)}
TOKENS = (
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
)


def extract_frontmatter(text):
    lines = text.splitlines()
    meta = {}
    if not lines or lines[0].strip() != "---":
        return meta
    for i, line in enumerate(lines[1:], 2):
        if line.strip() == "---":
            break
        for key in ("name", "description"):
            if line.startswith(key + ":"):
                value = line[len(key) + 1 :].strip()
                if value.startswith('"'):
                    value = json.loads(value)
                meta[key] = (i, value)
    return meta


def source_range_details(context, system, workspace, raw):
    attributions = []
    for i, item in enumerate(context.get("injected", [])):
        path = item["path"]
        start = item["start_line"]
        end = item["end_line"]
        scope = item.get("scope", "full")
        previous = (
            raw.get("injected", [])[i] if i < len(raw.get("injected", [])) else {}
        )
        source = workspace.get(path)
        excerpt = "".join(source.splitlines(keepends=True)[start - 1 : end]).rstrip(
            "\r\n"
        )
        exact = bool(excerpt) and excerpt in system
        verdict = "literal-source-exact" if exact else "unverified"
        used = excerpt if exact else ""
        if scope == "metadata":
            meta = extract_frontmatter(source)
            if {"name", "description"} <= meta.keys():
                entry = (
                    "- "
                    + meta["name"][1]
                    + " ("
                    + path
                    + "): "
                    + meta["description"][1]
                )
                field = next(
                    (k for k, (line, _) in meta.items() if line == start == end), None
                )
                if field and entry in system:
                    verdict = "catalog-field-exact"
                    used = meta[field][1]
        attributions.append(
            {
                "path": path,
                "scope": scope,
                "start_line": start,
                "end_line": end,
                "runner_attribution_matches": all(
                    previous.get(k) == v for k, v in item.items()
                ),
                "runner_verification": previous.get("verification"),
                "verified_as": verdict,
                "literal_raw_source_in_system": exact,
                "exposed_bytes": len(used.encode()),
                "exposed_sha256": sha(used.encode()),
            }
        )
    return attributions


def outputs(result, op):
    if not isinstance(result, dict):
        return []
    if op == "read" and "path" in result:
        text = result.get("text", "")
        return [
            (result["path"], "read", result.get("start", 0), result.get("end", 0), text)
        ]
    if op == "search":
        return [
            (m["path"], "search", m["line"], m["line"], m["snippet"])
            for m in result.get("matches", [])
        ]
    if op == "list":
        return [(p, "list", 0, 0, "") for p in result.get("paths", [])]
    return []


def audit(row, trial, lab, meta, corpus, all_ids, solver):
    task, arm = row["task"], row["arm"]
    path = trial / "trace/trace.jsonl"
    events = [json.loads(line) for line in path.read_text().splitlines() if line]
    warnings = []
    violations = []

    def issue(code, **details):
        violations.append({"code": code, **details})

    if (
        len(events) < 2
        or events[0].get("event") != "start"
        or events[-1].get("event") != "end"
    ):
        raise ValueError(f"Incomplete trial ledger {row['id']}")
    start, end = events[0], events[-1]
    context = load(lab / "contexts" / task / (arm + ".json"))
    available = load(lab / "available" / task / (arm + ".json"))
    manifest = meta["tasks"][task]["conditions"][arm]
    task_body = (trial / "request.txt").read_text()
    expected_system = PROTOCOL + ("\n\n" + context["text"] if context["text"] else "")
    if start["head"] != manifest["commit"] or start["model_requested"] != solver:
        issue("unexpected_initial_commit_or_solver")
    if start["task_sha256"] != sha(task_body.encode()) or start["system_sha256"] != sha(
        expected_system.encode()
    ):
        issue("initial_prompt_hash_changed")
    if sha(context["text"].encode()) != manifest["injected_text_sha256"]:
        issue("frozen_context_hash_changed")
    by_turn = defaultdict(lambda: defaultdict(list))
    last_turn = 0
    last_rank = -1
    ranks = {
        "model_request": 0,
        "model_response": 1,
        "provider_error": 1,
        "tool_action": 2,
        "protocol_error": 2,
    }
    for line, event in enumerate(events[1:-1], 2):
        kind = event.get("event")
        turn = event.get("turn")
        if kind not in ranks or type(turn) is not int or turn < 1:
            issue("unexpected_ledger_event", line=line)
            continue
        if turn != last_turn and (turn != last_turn + 1 or kind != "model_request"):
            issue("turn_order", line=line, turn=turn)
        if turn == last_turn and ranks[kind] < last_rank:
            issue("event_order", line=line, turn=turn)
        by_turn[turn][kind].append((line, event))
        last_turn = turn
        last_rank = ranks[kind]
    rows = []
    links = []
    expected_history = []
    token_totals = Counter()
    missing_tokens = Counter()
    models = set()
    confirmed_requests = 0
    actual_systems = []
    risk = []
    turns_data = []
    file_data = defaultdict(Counter)
    tool_totals = defaultdict(Counter)
    exposed_foreign = set()
    foreign_tokens = [x for x in all_ids if x != row["id"]]

    def check_foreign(value, turn):
        for other in foreign_tokens:
            if re.search(
                r"(?<![0-9a-z])" + re.escape(other) + r"(?![0-9a-z])", value, re.I
            ):
                key = (turn, other)
                if key not in exposed_foreign:
                    exposed_foreign.add(key)
                    issue(
                        "foreign_trial_identifier_in_host_content",
                        turn=turn,
                        other=other,
                    )

    with FrozenWorkspace(
        trial / "checkout", manifest["commit"], start["allowed_writes"]
    ) as ws:
        if set(available) != (set(corpus) & ws.names):
            issue("offered_document_set_differs_from_initial_tree")
        for name, sig in available.items():
            try:
                text = ws.get(name).encode()
                if len(text) != sig["bytes"] or sha(text) != sig["sha256"]:
                    issue("offered_document_bytes_changed", path=name)
            except RequestError:
                issue("offered_document_unreadable", path=name)
        # Verify each attributed source against recorded request bytes. A transmission
        # becomes evidence of delivery only after the provider returns a response.
        seen_systems = defaultdict(list)
        for t, sequence in sorted(by_turn.items()):
            if (
                len(sequence["model_request"]) == 1
                and len(sequence["model_response"]) == 1
            ):
                seen_systems[sequence["model_request"][0][1]["system"]].append(t)
        attribution = start.get("context_attribution", {})
        injection = source_range_details(
            context, next(iter(seen_systems), ""), ws, attribution
        )
        all_verifications = [
            (turns, source_range_details(context, body, ws, attribution))
            for body, turns in seen_systems.items()
        ]
        for i, ent in enumerate(injection):
            exact_turns = sorted(
                t
                for turns, checks in all_verifications
                if checks[i]["verified_as"] != "unverified"
                for t in turns
            )
            ent["verified_in_confirmed_turns"] = exact_turns
            if not exact_turns or not ent["runner_attribution_matches"]:
                issue("injected_source_cannot_be_verified", path=ent["path"])
            elif len(exact_turns) < sum(len(turns) for turns in seen_systems.values()):
                issue("injection_differs_between_confirmed_requests", path=ent["path"])
        catalog = []
        for item in context.get("listed", []):
            name = item if isinstance(item, str) else item["path"]
            label = item if isinstance(item, str) else item.get("label", name)
            if not any(label in body for body in seen_systems) or name not in available:
                issue("catalog_source_missing", path=name)
            else:
                catalog.append(name)
        finished = False
        for turn, ev in sorted(by_turn.items()):
            if len(ev["model_request"]) != 1:
                issue("request_count", turn=turn)
                continue
            _, request = ev["model_request"][0]
            payload = json.loads(request["prompt"])
            history = payload.get("history", [])
            if finished or payload != {
                "task": task_body,
                "write_paths": ws.allowed,
                "turn": turn,
                "turn_limit": start["turn_limit"],
                "history": expected_history,
            }:
                issue("request_history_or_control_fields_differ", turn=turn)
            actual_system = request["system"]
            if actual_system != expected_system:
                issue("unverifiable_or_cross_condition_system_input", turn=turn)
            actual_systems.append(sha(actual_system.encode()))
            confirmed = len(ev["model_response"]) == 1
            if confirmed:
                confirmed_requests += 1
                check_foreign(actual_system, turn)
                check_foreign(payload.get("task", ""), turn)
            # Inspect the actual submitted history, not just the host's planned seen_next_turn field.
            for slot, record in enumerate(history):
                for j, item in enumerate(record.get("results", [])):
                    if (
                        slot < len(links)
                        and j < len(links[slot])
                        and item == links[slot][j]["item"]
                    ):
                        receipt = links[slot][j]
                        receipt["sent"].append(turn)
                        if confirmed:
                            receipt["confirmed"].append(turn)
                    elif confirmed:
                        issue(
                            "unattributed_tool_result_in_request",
                            turn=turn,
                            slot=slot,
                            index=j,
                        )
                    if confirmed:
                        body = item.get("result", {})
                        for name, kind, lo, hi, excerpt in outputs(
                            body, item.get("op")
                        ):
                            check_foreign(name + "\n" + excerpt, turn)
                            if (
                                not isinstance(name, str)
                                or (name not in ws.names)
                                or (name in corpus and name not in available)
                            ):
                                issue(
                                    "forbidden_file_or_other_condition_delivered",
                                    turn=turn,
                                    path=name,
                                    kind=kind,
                                )
            if not confirmed:
                if len(ev["provider_error"]) != 1 or ev["model_response"]:
                    issue("response_count", turn=turn)
                else:
                    issue(
                        "provider_transport",
                        turn=turn,
                        reason=ev["provider_error"][0][1].get("reason"),
                    )
                continue
            response = ev["model_response"][0][1]
            reported = response.get("models", [])
            if reported != [solver]:
                issue("solver_identity_mismatch", turn=turn, reported=reported)
            models.update(reported)
            usage = response.get("usage", {})
            for k in TOKENS:
                if type(usage.get(k)) is int:
                    token_totals[k] += usage[k]
                else:
                    missing_tokens[k] += 1
            turns_data.append(
                {
                    "turn": turn,
                    "request_bytes": len(request["prompt"].encode())
                    + len(actual_system.encode()),
                    "models": reported,
                    "usage": usage,
                }
            )
            try:
                actions = parse_actions(response["text"])
            except RequestError as error:
                if (
                    len(ev["protocol_error"]) != 1
                    or ev["tool_action"]
                    or ev["protocol_error"][0][1].get("error") != str(error)
                ):
                    issue("protocol_error_not_reproducible", turn=turn)
                expected_history.append(
                    {"previous_response": response["text"], "error": str(error)}
                )
                links.append([])
                continue
            if ev["protocol_error"] or len(actions) != len(ev["tool_action"]):
                issue("tool_action_count", turn=turn)
            used = 0
            outputs_in_round = []
            batch = []
            for i, (action, (line, logged)) in enumerate(
                zip(actions, ev["tool_action"])
            ):
                op = action.get("op")
                if logged.get("index") != i or logged.get("requested") != action:
                    issue(
                        "tool_action_does_not_match_model_response",
                        line=line,
                        turn=turn,
                        index=i,
                    )
                try:
                    if used >= ROUND_RESPONSE_BUDGET and op in {
                        "read",
                        "search",
                        "list",
                    }:
                        raise RequestError(
                            "Round response budget reached. Repeat this operation next turn."
                        )
                    result = ws.apply(action)
                    if (
                        op in {"read", "search", "list"}
                        and used + len(compact(result)) > ROUND_RESPONSE_BUDGET
                    ):
                        raise RequestError(
                            "Round response budget reached. Repeat a smaller operation next turn."
                        )
                    expected = {"op": op, "result": result}
                except RequestError as exc:
                    expected = {"op": op, "error": str(exc)}
                item = logged.get("seen_next_turn", {})
                receipt = {
                    "line": line,
                    "turn": turn,
                    "index": i,
                    "op": op,
                    "requested_path": action.get("path"),
                    "requested_glob": action.get("glob"),
                    "item": item,
                    "sent": [],
                    "confirmed": [],
                    "verified": expected == item,
                    "bytes": len(compact(item).encode()),
                }
                outputs_in_round.append(item)
                batch.append(receipt)
                rows.append(receipt)
                used += len(compact(item))
            if (
                actions[-1].get("op") == "finish"
                and outputs_in_round
                and "error" not in outputs_in_round[-1]
            ):
                finished = True
            else:
                expected_history.append(
                    {"actions": actions, "results": outputs_in_round}
                )
                links.append(batch)
        if sorted(end.get("changed_files", [])) != ws.changes():
            issue("final_changed_paths_do_not_replay")
        for edited, content in ws.edits.items():
            path_now = trial / "checkout" / edited
            if (
                path_now.is_symlink()
                or not path_now.is_file()
                or path_now.read_bytes() != content.encode()
            ):
                issue("graded_checkout_differs_from_recorded_edits", path=edited)
        initial_names = set(ws.files)
    op_audit = []
    for receipt in rows:
        turn = receipt["turn"]
        op = receipt["op"]
        name = receipt["requested_path"]
        item = receipt["item"]
        sent = receipt["sent"]
        confirmed = receipt["confirmed"]
        count = tool_totals[op]
        count["requested"] += 1
        count["response_bytes"] += receipt["bytes"]
        if "error" in item:
            count["rejected"] += 1
            if name:
                file_data[name]["denied_requests"] += 1
            if name in corpus and name not in available:
                count["denied_unavailable_condition_file"] += 1
            if item["error"] in {
                "Path is unavailable",
                "Invalid relative glob",
                "Write outside the authorized task paths",
                "Links are unavailable",
            }:
                count["denied_boundary"] += 1
        if confirmed:
            count["confirmed_results"] += 1
        elif sent:
            count["unconfirmed_results"] += 1
        else:
            count["never_submitted_results"] += 1
        if not receipt["verified"]:
            target = violations if confirmed or op in {"write", "replace"} else warnings
            target.append(
                {
                    "code": "tool_result_differs_from_replay",
                    "turn": turn,
                    "index": receipt["index"],
                }
            )
        if op == "read" and name:
            file_data[name]["attempted_reads"] += 1
            if "error" not in item:
                file_data[name]["successful_read_requests"] += 1
        delivered = []
        for p, kind, lo, hi, body in outputs(item.get("result"), op):
            record = file_data[p]
            encoded = body.encode()
            delivered.append(
                {
                    "path": p,
                    "kind": kind,
                    "start": lo,
                    "end": hi,
                    "bytes": len(encoded),
                    "text_sha256": sha(encoded) if body else None,
                }
            )
            if not confirmed:
                record["unconfirmed" if sent else "never_delivered"] += 1
                continue
            positive = kind == "list" or bool(body)
            if not positive:
                record["opened_empty"] += 1
                continue
            record[
                {"read": "reads", "search": "search_hits", "list": "listed"}[kind]
            ] += 1
            if body:
                record["tool_content_bytes"] += len(encoded)
                record["repeated_history_content_bytes"] += len(encoded) * len(
                    confirmed
                )
            if body and p == "CHANGELOG.md":
                low, high = HISTORY_RANGES[task]
                if lo <= high and hi >= low:
                    risk.append(
                        {
                            "type": "possible_prior_answer",
                            "source": p,
                            "lines": [lo, hi],
                            "mode": kind,
                            "first_confirmed_turn": confirmed[0],
                            "excerpt_sha256": sha(encoded),
                        }
                    )
            if (
                body
                and p.startswith("docs/release/")
                and re.search(
                    r"(archive.{0,60}(?:commit|label)|(?:task ID|task.s messages).{0,80}(?:text|copied|reply))",
                    body,
                    re.I | re.S,
                )
            ):
                risk.append(
                    {
                        "type": "possible_prior_answer",
                        "source": p,
                        "lines": [lo, hi],
                        "mode": kind,
                        "first_confirmed_turn": confirmed[0],
                        "excerpt_sha256": sha(encoded),
                    }
                )
        op_audit.append(
            {
                "line": receipt["line"],
                "turn": turn,
                "index": receipt["index"],
                "op": op,
                "requested_path": name,
                "requested_glob": receipt["requested_glob"],
                "error": item.get("error"),
                "verified_against_source": receipt["verified"],
                "result_sha256": sha(compact(item).encode()),
                "sent_in_turns": sent,
                "confirmed_in_turns": confirmed,
                "returned": delivered,
            }
        )
    if confirmed_requests:
        for entry in injection:
            f = file_data[entry["path"]]
            if entry["verified_as"] != "unverified":
                f[
                    "injected_metadata"
                    if entry["scope"] == "metadata"
                    else "injected_body"
                ] += 1
                f["injected_bytes"] += entry["exposed_bytes"]
        for p in catalog:
            file_data[p]["catalog_listed"] += 1
    for p, row_stats in file_data.items():
        row_stats["initial_present"] = int(p in initial_names)
    verified_open = sorted(p for p, f in file_data.items() if f["reads"])
    verified_matched = sorted(p for p, f in file_data.items() if f["search_hits"])
    verified_listed = sorted(p for p, f in file_data.items() if f["listed"])
    if (
        verified_open != sorted(end.get("opened", []))
        or verified_matched != sorted(end.get("content_matched", []))
        or verified_listed != sorted(end.get("listed", []))
    ):
        warnings.append({"code": "summary_does_not_match_confirmed_request_content"})
    execution = load(trial / "execution.json")
    if (
        execution.get("id") != row["id"]
        or execution.get("status") != end.get("status")
        or end.get("status") == "provider_error"
    ):
        issue("unsuitable_execution_receipt")
    outcome = {
        "status": end["status"],
        "turns": len(by_turn),
        "confirmed_requests": confirmed_requests,
        "models": sorted(models),
        "elapsed_seconds": execution.get("elapsed_seconds"),
        "tool_wall_seconds": None,
        "turn_wall_seconds": None,
        "usage": dict(token_totals),
        "missing_usage_turns": dict(missing_tokens),
        "tools": {k: dict(v) for k, v in tool_totals.items()},
        "prior_answer_exposures": risk,
        "issues": violations,
        "warnings": warnings,
        "valid": not violations,
        "injection": injection,
        "catalog": catalog,
        "actual_system_sha256": sorted(set(actual_systems)),
        "per_turn": turns_data,
        "operations": op_audit,
    }
    return outcome, file_data, available
