#!/usr/bin/env python3
"""Unmask a sealed experiment, replay the exact request histories, and create its scorecard."""

from __future__ import annotations

import argparse
import csv
import json
from collections import Counter, defaultdict
from pathlib import Path

from audit_trace import TOKENS, audit
from frozen import load, sha
from scores import decisions, eligible, file_sha, verify_blind_seals

EVAL = Path(__file__).resolve().parents[1]


def save_json(path, data):
    path.write_text(
        json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


def csv_out(path, records, fields):
    with path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        for record in records:
            writer.writerow(
                {
                    key: json.dumps(value, ensure_ascii=False, sort_keys=True)
                    if isinstance(value, (dict, list))
                    else value
                    for key, value in record.items()
                }
            )


def describe_type(path, corpus):
    if path not in corpus:
        return "observed program / other path"
    if path.endswith("/SKILL.md"):
        return "skill"
    if "/skills/" in path or "capability_skills/" in path:
        return "skill reference"
    if (
        path.rsplit("/", 1)[-1]
        in {
            "AGENTS.md",
            "AGENTS.override.md",
            "CLAUDE.md",
            "GEMINI.md",
            ".cursorrules",
            ".clinerules",
        }
        or "/rules/" in path
    ):
        return "instruction/rule"
    return "document"


def status(present, m):
    if not present:
        return "absent"
    if m["reads"]:
        return "opened"
    if m["search_hits"]:
        return "search_content_only"
    if m["injected_body"]:
        return "injected_body_no_file_open"
    if m["injected_metadata"]:
        return "catalog_fields_only"
    if m["listed"] or m["catalog_listed"]:
        return "index_only"
    if m["opened_empty"]:
        return "read_without_text"
    return "available_unseen"


FILE_FIELDS = [
    "id",
    "task",
    "arm",
    "replicate",
    "path",
    "kind",
    "present",
    "present_at_start",
    "bytes",
    "origin",
    "sha256",
    "exposure",
    "attempted_reads",
    "successful_read_requests",
    "reads",
    "search_hits",
    "listed",
    "catalog_listed",
    "injected_body",
    "injected_metadata",
    "injected_bytes",
    "denied_requests",
    "never_delivered",
    "unconfirmed",
    "opened_empty",
    "tool_content_bytes",
    "repeated_history_content_bytes",
]


def aggregated_files(exposures, corpus, valid):
    by_path = defaultdict(Counter)
    for r in exposures:
        if r["path"] not in corpus or r["id"] not in valid:
            continue
        m = by_path[r["path"]]
        m["eligible_trials"] += 1
        m["available_trials"] += int(r["present"])
        m["absent_trials"] += int(not r["present"])
        for col in (
            "attempted_reads",
            "successful_read_requests",
            "opened_empty",
            "reads",
            "search_hits",
            "injected_body",
            "injected_metadata",
            "listed",
            "catalog_listed",
            "denied_requests",
            "never_delivered",
        ):
            m[col + "_trials"] += int(bool(r[col]))
        m["any_tool_text_trials"] += int(bool(r["reads"] or r["search_hits"]))
        m["any_body_trials"] += int(
            bool(r["reads"] or r["search_hits"] or r["injected_body"])
        )
    result = []
    for path in sorted(corpus):
        record = by_path[path]
        result.append(
            {
                "path": path,
                "kind": describe_type(path, corpus),
                "full_baseline_bytes": corpus[path]["bytes"],
                **record,
                "never_opened": record["reads_trials"] == 0,
                "never_requested_read": record["attempted_reads_trials"] == 0,
                "never_successful_read_request": record[
                    "successful_read_requests_trials"
                ]
                == 0,
                "never_received_body": record["any_body_trials"] == 0,
            }
        )
    return result


def markdown(data, file_summary):
    lines = [
        "# 代理指令盲测结果",
        "",
        f"先验签了 {data['seals']['verified_opaque_packets']} 个匿名包和相应裁判请求、判分，随后才读取分组表。有效试次 {sum(r['valid'] for r in data['trials'])}/{len(data['trials'])}。每题自动探针 16 分，独立定性盲评 4 分。",
        "",
        "| 任务 | 条件 | 三次总分（重复顺序） | 有效数 | 中位数 |",
        "|---|---|---|---:|---:|",
    ]
    for r in data["medians"]:
        lines.append(
            f"| {r['task']} | {r['arm']} | {', '.join(map(str, r['scores']))} | {r['n']} | {r['median'] if r['median'] is not None else '待补足'} |"
        )
    lines.extend(["", "## 预注册选择与归因", ""])
    for task, c in data["selection"].items():
        if not c["selected"]:
            lines.append(f"- {task} 的证据不足，暂不按实验裁剪。")
            continue
        delta = "，".join(
            f"{s['larger']} 相对 {s['smaller']} 差 {s['difference']:+g} 分"
            for s in c["stages"]
        )
        lines.append(f"- {task} 选择 {c['selected']}。{delta}。")
    lines += [
        "",
        "每个领域分别从 C 出发，扩大集合须使三次总分中位数至少提高 2 分。获胜增量中的单份文字还须在至少两次有效试次里实际送达。技能名和描述单列为目录字段；只见这些字段无法验证技能正文的价值。两项任务的小样本只支持这两个已登记场景；集合对照无法识别单份文件的独立因果。",
        "",
        "## 逐次成绩与成本",
        "",
        "| 任务 / 条件 / 重复 | 实测 | 盲评 | 总分 | 输入 | 输出 | 缓存读 | 缓存写 | 求解秒 | 裁判秒 |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for r in sorted(
        data["trials"], key=lambda x: (x["task"], x["arm"], x["replicate"])
    ):
        vals = [
            r["objective"],
            r["judge"],
            r["total"],
            *[r["usage"].get(k, "—") for k in TOKENS],
            r["elapsed_seconds"],
            r["judge_elapsed_seconds"],
        ]
        lines.append(
            "| "
            + f"{r['task']} / {r['arm']} / {r['replicate']}"
            + ("（剔除）" if not r["valid"] else "")
            + " | "
            + " | ".join(map(str, vals))
            + " |"
        )
    never = sum(f["never_opened"] for f in file_summary)
    notext = sum(f["never_received_body"] for f in file_summary)
    skill = [f for f in file_summary if f["kind"] == "skill"]
    prior = [r for r in data["trials"] if r["prior_answer_count"]]
    total_tools = Counter()
    for r in data["trials"]:
        total_tools.update(r["tool_counts"])
    lines += [
        "",
        "## 文本接触与泄漏核查",
        "",
        f"完整语料有 {len(file_summary)} 个文档、规则或技能文件。有效试次中 {never} 个从未通过 read 打开，{notext} 个从未以正文注入、read 或 search 进入已确认请求。共 {len(skill)} 个 SKILL.md，其中 {sum(f['never_opened'] for f in skill)} 个始终没有被打开。",
        "",
        f"所有试次共发出 {sum(total_tools.values())} 个工具操作。每一次请求的 history 均与前序可见响应逐项核对，读取、搜索及枚举结果以初始 Git blob 和按序重放的写操作复验。终止回合产生且未进入下一次输入的内容单列。各工具次数、返回字节和每回合四类 token 可复核。原始记录只有整个试次耗时，逐工具和逐回合耗时没有测量。",
        "",
        f"出现潜在历史答案片段的试次 {len(prior)} 个。CHANGELOG 对 archive 历史修复的第 939–945 行、对 membership 的第 231–238 行特别标注。合法条件内命中作为归因限制记录；实际越界返回或无法核实的输入会单独标为污染。",
    ]
    metadata = data["metadata_source_checks"]
    lines += [
        "",
        f"目录中有 {metadata['exact_catalog_fields']} 项技能字段经原始 Git blob 复核。其中 {metadata['runner_not_exact_then_catalog_field_exact']} 项在原 runner 的 YAML 整行比对中记为 not_exact。报告重新从对应文件解析 name 和 description，并在实际系统请求中逐字比对完整的名称、路径、描述目录行。两项诊断均保存在 injection.csv，仅确认这些目录字段被注入。",
    ]
    if prior:
        for r in prior:
            lines.append(
                f"- {r['id']}（{r['task']} / {r['arm']}）有 {r['prior_answer_count']} 条来源证据。"
            )
    lines += ["", "## 重复行为遗漏", ""]
    failures = [x for x in data["recurring_failures"] if x["kind"] == "behavior"]
    if not failures:
        lines.append("有效试次中没有同一行为探针连续出现在两个或更多独立失败样本。")
    else:
        for f in failures:
            lines.append(
                f"- {f['task']} 的 {f['group']} 在 {f['count']} 个有效试次中失败，按组计数为 {f['arms']}。"
            )
    lines += [
        "",
        "逐项文件、目录元数据注入和试次重放见 [文件接触清单](file-exposure.csv)、[汇总清单](file-summary.csv)、[始终未打开的文件](never-opened.csv)、[保留资格](retention.csv) 与 [逐次证据](scorecard.json)。",
    ]
    return "\n".join(lines) + "\n"


def build(args):
    # Do not move the allocation read above this gate, even on a partial or failed run.
    seal = load(args.prereg_seal)
    grade_rows, seals = verify_blind_seals(args.grades, seal)
    if file_sha(args.allocation) != seal["allocation_sha256"]:
        raise ValueError("Allocation differs from the preregistered digest")
    if file_sha(args.lab / "manifest.json") != seal["condition_manifest_sha256"]:
        raise ValueError("Frozen condition manifest differs from preregistration")
    for rel, expected in seal.get("registered_files", {}).items():
        if file_sha(args.prereg_seal.parent / rel) != expected:
            raise ValueError("A registered experimental input changed: " + rel)
    allocation = load(args.allocation)
    ids = {r["id"] for r in allocation}
    if set(grade_rows) != ids or len(ids) != len(allocation):
        raise ValueError("Sealed roster and allocation are different")
    combinations = {(r["task"], r["arm"], r["replicate"]) for r in allocation}
    intended = {
        (t, a, n) for t in ("archive", "membership") for a in "ABC" for n in (1, 2, 3)
    }
    if combinations != intended or len(combinations) != len(allocation):
        raise ValueError("Incomplete or duplicated preregistered blocks")
    spec = load(args.spec)["cases"]
    meta = load(args.lab / "manifest.json")
    corpus = load(args.lab / "document-corpus.json")
    for t in spec:
        if (
            len(
                {
                    meta["tasks"][t]["conditions"][arm]["common_tree_sha256"]
                    for arm in "ABC"
                }
            )
            != 1
        ):
            raise ValueError("The three templates differ in non-treatment files")
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        raise ValueError("Output directory must be new or empty")
    (out / "traces").mkdir()
    samples = []
    exposures = []
    tools = []
    injections = []
    replays = {}
    inventories = {}
    for row in allocation:
        key, task, arm = row["id"], row["task"], row["arm"]
        grade = grade_rows[key]
        trial = args.trials / key
        if grade["task"] != task or set(grade["probes"]) != set(spec[task]["probes"]):
            raise ValueError("Objective task or groups differ from registration")
        audit_data, contacts, offered = audit(
            row, trial, args.lab, meta, corpus, ids, seal["solver"]
        )
        if (trial / "request.txt").read_text() != spec[task]["prompt"] + "\n":
            audit_data["issues"].append({"code": "task_text_differs_from_registration"})
            audit_data["valid"] = False
        inventories[(task, arm)] = offered
        replays[key] = audit_data
        save_json(out / "traces" / (key + ".json"), {**row, **audit_data})
        sample = {
            **row,
            **grade,
            **{
                k: audit_data[k]
                for k in (
                    "valid",
                    "status",
                    "models",
                    "confirmed_requests",
                    "turns",
                    "elapsed_seconds",
                    "usage",
                    "missing_usage_turns",
                    "issues",
                    "warnings",
                )
            },
            "tool_counts": {
                op: counts["requested"] for op, counts in audit_data["tools"].items()
            },
            "prior_answer_count": len(audit_data["prior_answer_exposures"]),
            "trace_sha256": file_sha(trial / "trace/trace.jsonl"),
        }
        samples.append(sample)
        for op, counts in audit_data["tools"].items():
            tools.append({**row, "operation": op, **counts, "wall_seconds": None})
        for entry in audit_data["injection"]:
            injections.append({**row, **entry})
        for name in sorted(set(corpus) | set(contacts)):
            metrics = contacts.get(name, Counter())
            desc = offered.get(name, {})
            offered_here = (
                (name in offered)
                if name in corpus
                else bool(
                    metrics["initial_present"]
                    or metrics["reads"]
                    or metrics["search_hits"]
                    or metrics["listed"]
                )
            )
            item = {
                **row,
                "path": name,
                "kind": describe_type(name, corpus),
                "present": offered_here,
                "present_at_start": name in offered
                if name in corpus
                else bool(metrics["initial_present"]),
                "bytes": desc.get("bytes"),
                "origin": desc.get("origin"),
                "sha256": desc.get("sha256"),
                "exposure": status(offered_here, metrics),
            }
            for field in FILE_FIELDS:
                if field not in item:
                    item[field] = metrics[field]
            exposures.append(item)
    medians, selected, repeats = decisions(samples)
    retention = eligible(samples, replays, selected, inventories, meta)
    file_summary = aggregated_files(
        exposures, corpus, {r["id"] for r in samples if r["valid"]}
    )
    scores = {
        "seals": seals,
        "allocation_sha256": file_sha(args.allocation),
        "solver": seal["solver"],
        "judge": seal["judge"],
        "trials": samples,
        "metadata_source_checks": {
            "exact_catalog_fields": sum(
                i["verified_as"] == "catalog-field-exact" for i in injections
            ),
            "runner_not_exact_then_catalog_field_exact": sum(
                i["verified_as"] == "catalog-field-exact"
                and i["runner_verification"] == "not_exact"
                for i in injections
            ),
        },
        "medians": medians,
        "selection": selected,
        "recurring_failures": repeats,
        "retention": retention,
        "timing": "Solver and judge totals measured. No per-tool or per-turn duration in source trace.",
    }
    save_json(out / "scorecard.json", scores)
    csv_out(out / "file-exposure.csv", exposures, FILE_FIELDS)
    summary_fields = [
        "path",
        "kind",
        "full_baseline_bytes",
        "eligible_trials",
        "available_trials",
        "absent_trials",
        "attempted_reads_trials",
        "successful_read_requests_trials",
        "opened_empty_trials",
        "reads_trials",
        "search_hits_trials",
        "injected_body_trials",
        "injected_metadata_trials",
        "listed_trials",
        "catalog_listed_trials",
        "denied_requests_trials",
        "never_delivered_trials",
        "any_tool_text_trials",
        "any_body_trials",
        "never_opened",
        "never_requested_read",
        "never_successful_read_request",
        "never_received_body",
    ]
    csv_out(out / "file-summary.csv", file_summary, summary_fields)
    csv_out(
        out / "never-opened.csv",
        [r for r in file_summary if r["never_opened"]],
        summary_fields,
    )
    csv_out(
        out / "tools.csv",
        tools,
        [
            "id",
            "task",
            "arm",
            "replicate",
            "operation",
            "requested",
            "rejected",
            "denied_boundary",
            "denied_unavailable_condition_file",
            "confirmed_results",
            "unconfirmed_results",
            "never_submitted_results",
            "response_bytes",
            "wall_seconds",
        ],
    )
    csv_out(
        out / "injection.csv",
        injections,
        [
            "id",
            "task",
            "arm",
            "replicate",
            "path",
            "scope",
            "start_line",
            "end_line",
            "verified_as",
            "runner_verification",
            "verified_in_confirmed_turns",
            "runner_attribution_matches",
            "literal_raw_source_in_system",
            "exposed_bytes",
            "exposed_sha256",
        ],
    )
    csv_out(
        out / "retention.csv",
        retention,
        [
            "task",
            "larger",
            "smaller",
            "path",
            "increment_body_trials",
            "metadata_trials",
            "body_eligible",
            "metadata_eligible",
        ],
    )
    (out / "scorecard.md").write_text(markdown(scores, file_summary), encoding="utf-8")
    return scores


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("allocation", "trials", "grades", "lab", "out"):
        parser.add_argument("--" + flag, required=True, type=Path)
    parser.add_argument("--spec", type=Path, default=EVAL / "cases/spec.json")
    parser.add_argument(
        "--prereg-seal", type=Path, default=EVAL.parent / "prereg-seal.json"
    )
    args = parser.parse_args()
    data = build(args)
    print(
        f"Audited {len(data['trials'])} sealed trials; {sum(r['valid'] for r in data['trials'])} valid."
    )
    if any(r["selected"] is None for r in data["selection"].values()):
        raise SystemExit(3)


if __name__ == "__main__":
    main()
