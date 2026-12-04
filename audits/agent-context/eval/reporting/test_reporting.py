"""Synthetic 18-trial study. No real allocation, trial data or model process is opened."""

from __future__ import annotations

import csv
import json
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace
import unittest

from report import build, save_json
from frozen import sha
from scores import file_sha, verify_blind_seals
from run import run_trial
from workspace import Workspace
from backend import Reply


SCORE_PLAN = {
    "archive": {"A": [12, 14, 16], "B": [12, 14, 16], "C": [10, 12, 14]},
    "membership": {"A": [10, 12, 14], "B": [8, 10, 12], "C": [10, 10, 10]},
}
SOLVER = "fixture-solver"
JUDGE = "fixture-judge"


def put(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, str):
        path.write_text(data)
    else:
        save_json(path, data)


def git(path, *args):
    return (
        subprocess.check_output(
            [
                "git",
                "-c",
                "user.name=Test Fixture",
                "-c",
                "user.email=unit@example.invalid",
                "-c",
                "core.hooksPath=/dev/null",
                "-C",
                str(path),
                *args,
            ]
        )
        .decode()
        .strip()
    )


class NoModels:
    def generate(self, system, prompt):
        turn = json.loads(prompt)["turn"]
        if turn == 1:
            actions = [
                {"op": "read", "path": "AGENTS.md"},
                {"op": "search", "text": "history-note", "glob": "CHANGELOG.md"},
                {"op": "list", "glob": "*"},
                {"op": "read", "path": "../../some-other-workspace"},
                {"op": "read", "path": "docs/domain.md"},
            ]
        else:
            actions = [
                {"op": "write", "path": "program.txt", "content": "changed\n"},
                {"op": "read", "path": "AGENTS.md"},
                {"op": "finish"},
            ]
        return Reply(
            json.dumps({"actions": actions}),
            (SOLVER,),
            {
                "input_tokens": 5,
                "output_tokens": 3,
                "cache_read_input_tokens": 2,
                "cache_creation_input_tokens": 1,
            },
        )


def fixture(root):
    lab = root / "lab"
    trials = root / "trials"
    grades = root / "grades"
    prereg = root / "prereg.json"
    mapping = root / "map.json"
    specpath = root / "spec.json"
    plain = "Keep current public behavior.\n"
    long = "Use the existing public API.\nCover edge behavior.\n"
    skill = "skills/review/SKILL.md"
    skillbody = '---\nname: review\ndescription: "Review a public contract"\n---\nKeep the executable case.\n'
    log = (
        "\n".join(
            "history-note" if i in (233, 941) else "historical row"
            for i in range(1, 950)
        )
        + "\n"
    )
    docall = {
        "AGENTS.md": long,
        "CHANGELOG.md": log,
        skill: skillbody,
        "docs/domain.md": "Contract boundary.\nOther rule.\n",
        "docs/unused.md": "An unvisited file.\n",
    }

    def descriptor(text, origin="versioned"):
        return {
            "bytes": len(text.encode()),
            "sha256": sha(text.encode()),
            "origin": origin,
        }

    put(lab / "document-corpus.json", {p: descriptor(t) for p, t in docall.items()})
    q = {f"behavior{i}": str(i) for i in range(8)}
    spec = {t: {"prompt": f"Local {t} work", "probes": q} for t in SCORE_PLAN}
    put(specpath, {"cases": spec})
    manifest = {"tasks": {}}
    rows = []
    packet_shas = {}
    judgment_shas = {}
    n = 0
    for task in SCORE_PLAN:
        slots = {}
        manifest["tasks"][task] = {
            "conditions": slots,
            "domain_source_lines": {"docs/domain.md": [{"start": 1, "end": 1}]},
        }
        for arm in "ABC":
            docs = (
                dict(docall)
                if arm == "A"
                else {
                    "AGENTS.md": plain,
                    **(
                        {"docs/domain.md": "Contract boundary.\n"} if arm == "B" else {}
                    ),
                }
            )
            offered = {
                p: descriptor(
                    t,
                    "domain-excerpt"
                    if arm == "B" and p.startswith("docs/")
                    else "versioned",
                )
                for p, t in docs.items()
            }
            sources = [
                {
                    "path": "AGENTS.md",
                    "scope": "full",
                    "start_line": 1,
                    "end_line": len(docs["AGENTS.md"].splitlines()),
                }
            ]
            text = docs["AGENTS.md"]
            listed = []
            if arm == "A":
                for line in (2, 3):
                    sources.append(
                        {
                            "path": skill,
                            "scope": "metadata",
                            "start_line": line,
                            "end_line": line,
                        }
                    )
                listed = [skill]
                text += f"\n- review ({skill}): Review a public contract\n"
            elif arm == "B":
                listed = ["docs/domain.md"]
                text += "可按需打开的领域参考\n- docs/domain.md\n"
            ctx = {"text": text, "injected": sources, "listed": listed}
            put(lab / "contexts" / task / (arm + ".json"), ctx)
            put(lab / "available" / task / (arm + ".json"), offered)
            for rep in (1, 2, 3):
                n += 1
                key = f"blind{n:05d}"
                trial = trials / key
                checkout = trial / "checkout"
                checkout.mkdir(parents=True)
                git(checkout, "init", "-q")
                for path, body in {**docs, "program.txt": "initial\n"}.items():
                    put(checkout / path, body)
                git(checkout, "add", ".")
                subprocess.run(
                    [
                        "git",
                        "-c",
                        "user.name=Test Fixture",
                        "-c",
                        "user.email=unit@example.invalid",
                        "-c",
                        "core.hooksPath=/dev/null",
                        "-C",
                        str(checkout),
                        "commit",
                        "-qm",
                        "Fixture",
                    ],
                    env={
                        "PATH": "/usr/bin:/bin",
                        "GIT_AUTHOR_DATE": "2022-01-01T00:00:00+00:00",
                        "GIT_COMMITTER_DATE": "2022-01-01T00:00:00+00:00",
                    },
                    check=True,
                )
                initial = git(checkout, "rev-parse", "HEAD")
                slots[arm] = {
                    "commit": initial,
                    "injected_text_sha256": sha(text.encode()),
                    "common_tree_sha256": "identical",
                }
                ticket = spec[task]["prompt"] + "\n"
                put(trial / "request.txt", ticket)
                (trial / "trace").mkdir()
                run_trial(
                    Workspace(checkout, {"paths": ["program.txt"]}),
                    ctx,
                    ticket,
                    trial / "trace",
                    NoModels(),
                    SOLVER,
                    turns=3,
                )
                put(
                    trial / "execution.json",
                    {
                        "id": key,
                        "returncode": 0,
                        "status": "finished",
                        "elapsed_seconds": 0.1,
                    },
                )
                rows.append({"id": key, "task": task, "arm": arm, "replicate": rep})
                judged = grades / key / "judgment"
                packet = grades / key / "blind/submission.json"
                pdata = {
                    "task": spec[task]["prompt"],
                    "criteria": [
                        {"id": f"Q{i}", "criterion": "Fixture criterion"}
                        for i in range(1, 5)
                    ],
                    "patch": "example",
                    "product": {"sample": "synthetic only"},
                }
                put(packet, pdata)
                raw = packet.read_text()
                packet_shas[key] = file_sha(packet)
                judgments = [
                    {
                        "id": f"Q{i}",
                        "score": int(i < 3),
                        "evidence": "Synthetic fixture evidence.",
                    }
                    for i in range(1, 5)
                ]
                put(
                    judged / "grade.json",
                    {
                        "score": 2,
                        "max_score": 4,
                        "requested_model": JUDGE,
                        "actual_model": JUDGE,
                        "grades": judgments,
                        "completed_utc": "2022-01-01T00:02:00+00:00",
                    },
                )
                put(judged / "prompt.txt", raw)
                put(judged / "system.txt", "fixture system")
                flags = [
                    "claude",
                    "--safe-mode",
                    "--strict-mcp-config",
                    "--disable-slash-commands",
                    "--no-session-persistence",
                    "--tools",
                    "",
                    "--system-prompt",
                    "fixture system",
                ]
                put(
                    judged / "request.json",
                    {
                        "stdin": raw,
                        "command": flags,
                        "requested_model": JUDGE,
                        "started_utc": "2022-01-01T00:01:00+00:00",
                    },
                )
                put(
                    judged / "provider.json",
                    {"usage": {"input_tokens": 4, "output_tokens": 2}},
                )
                judgment_shas[key] = {p.name: file_sha(p) for p in judged.iterdir()}
                score = SCORE_PLAN[task][arm][rep - 1] - 2
                put(
                    grades / key / "objective/summary.json",
                    {
                        "task": task,
                        "score": score,
                        "max_score": 16,
                        "probes": {p: i < score // 2 for i, p in enumerate(q)},
                    },
                )
    put(mapping, rows)
    put(lab / "manifest.json", manifest)
    put(
        grades / "packets-sealed.json",
        {"at": "2022-01-01T00:00:00+00:00", "packets": packet_shas},
    )
    put(
        grades / "judgments-sealed.json",
        {"at": "2022-01-01T00:03:00+00:00", "decisions": judgment_shas},
    )
    put(
        prereg,
        {
            "solver": SOLVER,
            "judge": JUDGE,
            "allocation_sha256": file_sha(mapping),
            "condition_manifest_sha256": file_sha(lab / "manifest.json"),
        },
    )
    return SimpleNamespace(
        allocation=mapping,
        trials=trials,
        lab=lab,
        grades=grades,
        out=root / "report",
        spec=specpath,
        prereg_seal=prereg,
    )


class ReportingTests(unittest.TestCase):
    def test_full_synthetic_report_and_tampered_inputs(self):
        with tempfile.TemporaryDirectory() as td:
            args = fixture(Path(td))
            result = build(args)
            self.assertTrue(
                all(x["valid"] for x in result["trials"]),
                [(x["id"], x["issues"]) for x in result["trials"] if not x["valid"]],
            )
            self.assertEqual(
                {t: r["selected"] for t, r in result["selection"].items()},
                {"archive": "B", "membership": "A"},
            )
            row = result["trials"][0]
            self.assertGreater(row["prior_answer_count"], 0)
            trace = json.loads(
                (args.out / "traces" / (row["id"] + ".json")).read_text()
            )
            self.assertEqual(trace["usage"]["input_tokens"], 10)
            self.assertEqual(trace["tools"]["read"]["denied_boundary"], 1)
            self.assertEqual(trace["tools"]["read"]["never_submitted_results"], 1)
            meta = [r for r in trace["injection"] if r["scope"] == "metadata"]
            self.assertTrue(
                all(
                    r["verified_as"] == "catalog-field-exact"
                    and r["runner_verification"] == "not_exact"
                    for r in meta
                ),
                meta,
            )
            with (args.out / "file-exposure.csv").open() as f:
                exposures = list(csv.DictReader(f))
            rootline = next(
                q
                for q in exposures
                if q["id"] == row["id"] and q["path"] == "AGENTS.md"
            )
            self.assertEqual((rootline["reads"], rootline["injected_body"]), ("1", "1"))
            history = next(
                q
                for q in exposures
                if q["id"] == row["id"] and q["path"] == "CHANGELOG.md"
            )
            self.assertEqual(
                (history["reads"], history["exposure"]), ("0", "search_content_only")
            )
            absent = next(
                q
                for q in exposures
                if q["arm"] == "C" and q["path"] == "docs/domain.md"
            )
            self.assertEqual(
                (absent["present"], absent["exposure"], absent["denied_requests"]),
                ("False", "absent", "1"),
            )
            eligible = [
                e for e in result["retention"] if e["path"].endswith("/SKILL.md")
            ][0]
            self.assertTrue(eligible["metadata_eligible"])
            self.assertFalse(eligible["body_eligible"])
            # Preserve intact seals; tampering with the confirmed host history is a true invalidity.
            trial = args.trials / row["id"]
            p = trial / "trace/trace.jsonl"
            events = [json.loads(l) for l in p.read_text().splitlines()]
            req = next(
                e for e in events if e["event"] == "model_request" and e["turn"] == 2
            )
            payload = json.loads(req["prompt"])
            foreign = result["trials"][1]["id"]
            payload["history"][0]["results"][0]["result"].update(
                path="outside/hidden.md", text=foreign
            )
            req["prompt"] = json.dumps(payload)
            p.write_text("\n".join(json.dumps(e) for e in events) + "\n")
            args.out = Path(td) / "polluted"
            bad = build(args)
            sample = next(r for r in bad["trials"] if r["id"] == row["id"])
            self.assertFalse(sample["valid"])
            self.assertIsNone(bad["selection"][row["task"]]["selected"])
            self.assertTrue(
                {
                    "unattributed_tool_result_in_request",
                    "forbidden_file_or_other_condition_delivered",
                    "foreign_trial_identifier_in_host_content",
                }
                <= {i["code"] for i in sample["issues"]}
            )
            # The sealed-packet check precedes reading any allocation, even a nonexistent one.
            (args.grades / row["id"] / "judgment/grade.json").write_text("{}")
            args.allocation = Path(td) / "unavailable-before-unmasking.json"
            args.out = Path(td) / "rejected"
            with self.assertRaisesRegex(ValueError, "Sealed judgment evidence changed"):
                build(args)
            self.assertFalse(args.out.exists())


if __name__ == "__main__":
    unittest.main()
