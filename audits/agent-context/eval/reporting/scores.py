"""Verify pre-unmasking evidence and apply the preregistered score and retention rules."""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from statistics import median
import re

from frozen import load, sha


def file_sha(path):
    return sha(path.read_bytes())


def verify_blind_seals(grades, seal, expected_count=18):
    """This function only sees opaque IDs. The caller opens allocation afterwards."""
    packet_seal = load(grades / "packets-sealed.json")
    judge_seal = load(grades / "judgments-sealed.json")
    packets = packet_seal["packets"]
    decisions = judge_seal["decisions"]
    if set(packets) != set(decisions) or len(packets) != expected_count:
        raise ValueError(
            "Cannot load the allocation until all opaque packets and judgments are sealed"
        )
    if datetime.fromisoformat(packet_seal["at"]) > datetime.fromisoformat(
        judge_seal["at"]
    ):
        raise ValueError("Packet and judgment seals are out of order")
    rows = {}
    for key, packet_hash in packets.items():
        if not re.fullmatch(r"[a-zA-Z0-9_-]{6,80}", key):
            raise ValueError("Unsafe opaque ID")
        room = grades / key
        packet = room / "blind/submission.json"
        judgment = room / "judgment"
        if file_sha(packet) != packet_hash:
            raise ValueError("Sealed anonymous packet changed")
        cert = decisions[key]
        required = {
            "request.json",
            "system.txt",
            "prompt.txt",
            "provider.json",
            "grade.json",
        }
        if not required <= cert.keys() or {
            p.name for p in judgment.iterdir() if p.is_file()
        } != set(cert):
            raise ValueError("Incomplete or changed set of sealed judgment files")
        for name, digest in cert.items():
            f = judgment / name
            if Path(name).name != name or f.is_symlink() or file_sha(f) != digest:
                raise ValueError("Sealed judgment evidence changed")
        request = load(judgment / "request.json")
        prompt = (judgment / "prompt.txt").read_text()
        if request["stdin"] != prompt or packet.read_text() != prompt:
            raise ValueError(
                "Actual judge input differs from the sealed anonymous packet"
            )
        system = (judgment / "system.txt").read_text()
        argv = request["command"]
        mandatory = {
            "--safe-mode",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--no-session-persistence",
        }
        if (
            not mandatory <= set(argv)
            or argv[argv.index("--tools") + 1] != ""
            or argv[argv.index("--system-prompt") + 1] != system
        ):
            raise ValueError("Judge isolation or recorded system differs")
        packet_data = load(packet)
        if set(packet_data) != {"task", "criteria", "patch", "product"}:
            raise ValueError("Unexpected material in judge packet")
        grade = load(judgment / "grade.json")
        provider = load(judgment / "provider.json")
        if (
            request["requested_model"] != seal["judge"]
            or grade["requested_model"] != seal["judge"]
            or grade["actual_model"] != seal["judge"]
        ):
            raise ValueError("Judge model does not match preregistration")
        vals = grade["grades"]
        if [x["id"] for x in vals] != ["Q1", "Q2", "Q3", "Q4"] or not all(
            type(x["score"]) is int and x["score"] in (0, 1) and x["evidence"].strip()
            for x in vals
        ):
            raise ValueError("Incomplete qualitative grades")
        if grade["score"] != sum(x["score"] for x in vals) or grade["max_score"] != 4:
            raise ValueError("Inconsistent sealed qualitative score")
        if datetime.fromisoformat(grade["completed_utc"]) > datetime.fromisoformat(
            judge_seal["at"]
        ):
            raise ValueError("Unexpected post-seal judgment")
        seconds = (
            datetime.fromisoformat(grade["completed_utc"])
            - datetime.fromisoformat(request["started_utc"])
        ).total_seconds()
        if seconds < 0:
            raise ValueError("Invalid judge timestamps")
        objective_file = room / "objective/summary.json"
        objective = load(objective_file)
        if (
            len(objective["probes"]) != 8
            or any(type(v) is not bool for v in objective["probes"].values())
            or objective["score"] != 2 * sum(objective["probes"].values())
            or objective["max_score"] != 16
        ):
            raise ValueError("Invalid recorded objective score")
        rows[key] = {
            "task": objective["task"],
            "objective": objective["score"],
            "judge": grade["score"],
            "total": objective["score"] + grade["score"],
            "probes": objective["probes"],
            "criteria": vals,
            "objective_sha256": file_sha(objective_file),
            "packet_sha256": packet_hash,
            "judgment_sha256": cert["grade.json"],
            "judge_model": grade["actual_model"],
            "judge_elapsed_seconds": round(seconds, 3),
            "judge_usage": {
                name: value
                for name, value in provider.get("usage", {}).items()
                if name
                in {
                    "input_tokens",
                    "output_tokens",
                    "cache_creation_input_tokens",
                    "cache_read_input_tokens",
                }
                and type(value) is int
            },
        }
    return rows, {
        "packets_sealed_at": packet_seal["at"],
        "judgments_sealed_at": judge_seal["at"],
        "packet_seal_sha256": file_sha(grades / "packets-sealed.json"),
        "judgment_seal_sha256": file_sha(grades / "judgments-sealed.json"),
        "verified_opaque_packets": len(rows),
    }


def decisions(rows):
    selection = {}
    stats = []
    problem = []
    for task in ("archive", "membership"):
        by_arm = {}
        for arm in "ABC":
            samples = [
                r for r in rows if r["task"] == task and r["arm"] == arm and r["valid"]
            ]
            samples.sort(key=lambda r: r["replicate"])
            reps = [r["replicate"] for r in samples]
            scores = [r["total"] for r in samples]
            sufficient = reps == [1, 2, 3]
            by_arm[arm] = median(scores) if sufficient else None
            stats.append(
                {
                    "task": task,
                    "arm": arm,
                    "scores": scores,
                    "ids": [r["id"] for r in samples],
                    "n": len(samples),
                    "replicates": reps,
                    "median": by_arm[arm],
                }
            )
        cases = [r for r in rows if r["task"] == task and r["valid"]]
        for group in cases[0]["probes"] if cases else {}:
            failing = [r for r in cases if not r["probes"][group]]
            if len(failing) >= 2:
                problem.append(
                    {
                        "task": task,
                        "kind": "behavior",
                        "group": group,
                        "count": len(failing),
                        "trials": [r["id"] for r in failing],
                        "arms": dict(Counter(r["arm"] for r in failing)),
                    }
                )
        for criterion in ("Q1", "Q2", "Q3", "Q4"):
            failing = [
                r
                for r in cases
                if next(c["score"] for c in r["criteria"] if c["id"] == criterion) == 0
            ]
            if len(failing) >= 2:
                problem.append(
                    {
                        "task": task,
                        "kind": "qualitative signal",
                        "group": criterion,
                        "count": len(failing),
                        "trials": [r["id"] for r in failing],
                        "arms": dict(Counter(r["arm"] for r in failing)),
                    }
                )
        if any(v is None for v in by_arm.values()):
            selection[task] = {
                "selected": None,
                "stages": [],
                "reason": "有效重复未达到每组恰好三次；保留/裁剪判定暂缺。",
            }
            continue
        current = "C"
        stages = []
        for option in "BA":
            difference = by_arm[option] - by_arm[current]
            chosen = difference >= 2
            stages.append(
                {
                    "larger": option,
                    "smaller": current,
                    "difference": difference,
                    "keep_increment": chosen,
                }
            )
            if chosen:
                current = option
        selection[task] = {"selected": current, "stages": stages}
    return stats, selection, problem


def contribution(trial, path, smaller_ranges=None):
    injected = (
        [
            i
            for i in trial["injection"]
            if i["path"] == path and i["verified_as"] != "unverified"
        ]
        if trial["confirmed_requests"]
        else []
    )
    meta = any(i["scope"] == "metadata" for i in injected)
    spans = [
        (i["start_line"], i["end_line"]) for i in injected if i["scope"] != "metadata"
    ]
    for operation in trial["operations"]:
        if operation["confirmed_in_turns"]:
            spans.extend(
                (result["start"], result["end"])
                for result in operation["returned"]
                if result["path"] == path
                and result["kind"] in ("read", "search")
                and result["bytes"]
            )
    if not smaller_ranges:
        return bool(spans), meta
    return any(
        any(
            not any(mapped["start"] <= ln <= mapped["end"] for mapped in smaller_ranges)
            for ln in range(lo, hi + 1)
        )
        for lo, hi in spans
    ), meta


def eligible(rows, replays, selection, available, meta):
    results = []
    for task, choice in selection.items():
        for stage in choice["stages"]:
            if not stage["keep_increment"]:
                continue
            big = stage["larger"]
            little = stage["smaller"]
            bigdocs = available[(task, big)]
            smalldocs = available[(task, little)]
            for path, descriptor in bigdocs.items():
                prev = smalldocs.get(path)
                if prev and prev["sha256"] == descriptor["sha256"]:
                    continue
                older_ranges = None
                if little == "B" and prev and prev.get("origin") == "domain-excerpt":
                    older_ranges = meta["tasks"][task]["domain_source_lines"].get(path)
                body_ids = []
                metadata_ids = []
                for sample in rows:
                    if (
                        sample["task"] != task
                        or sample["arm"] != big
                        or not sample["valid"]
                    ):
                        continue
                    body, metadata = contribution(
                        replays[sample["id"]], path, older_ranges
                    )
                    if body:
                        body_ids.append(sample["id"])
                    if metadata:
                        metadata_ids.append(sample["id"])
                results.append(
                    {
                        "task": task,
                        "larger": big,
                        "smaller": little,
                        "path": path,
                        "increment_body_trials": body_ids,
                        "metadata_trials": metadata_ids,
                        "body_eligible": len(body_ids) >= 2,
                        "metadata_eligible": len(metadata_ids) >= 2,
                    }
                )
    return results
