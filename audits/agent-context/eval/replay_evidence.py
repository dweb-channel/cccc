#!/usr/bin/env python3
"""Reconstruct isolated solutions from signed evidence, replay scoring, and optionally rebuild probes."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

EVAL = Path(__file__).resolve().parent
sys.path.insert(0, str(EVAL / "runner"))
from workspace import Workspace, write_spec


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def data(path):
    return json.loads(path.read_bytes())


def run(argv, *, env=None, cwd=None):
    input_env = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in {
            "PATH",
            "HOME",
            "USER",
            "LANG",
            "LC_ALL",
            "TMPDIR",
            "TZ",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
            "NODE_EXTRA_CA_CERTS",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "NO_PROXY",
            "ALL_PROXY",
        }
    }
    input_env["PYTHONDONTWRITEBYTECODE"] = "1"
    input_env.update(env or {})
    result = subprocess.run(
        argv,
        cwd=cwd,
        env=input_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    if result.returncode:
        raise RuntimeError(
            f"{Path(str(argv[0])).name} failed ({result.returncode}). "
            + result.stderr[-1600:]
        )
    return result.stdout


def matching_tree(first, second):
    left = {
        p.relative_to(first).as_posix(): sha(p) for p in first.rglob("*") if p.is_file()
    }
    right = {
        p.relative_to(second).as_posix(): sha(p)
        for p in second.rglob("*")
        if p.is_file()
    }
    differences = sorted(
        k for k in left.keys() | right.keys() if left.get(k) != right.get(k)
    )
    if differences:
        raise ValueError(f"Reproduced tree differs at {differences[:8]}")
    return left


def check_out(row, evidence, scratch, witnesses):
    key = row["id"]
    original = evidence / "raw/trials" / key
    trial = scratch / "trials" / key
    trial.mkdir(parents=True)
    (trial / "trace").mkdir()
    for rel in (
        "request.txt",
        "execution.json",
        "driver.log",
        "trace/summary.json",
        "trace/trace.jsonl",
    ):
        shutil.copyfile(original / rel, trial / rel)
    checkout = trial / "checkout"
    run(
        [
            sys.executable,
            "-B",
            EVAL / "conditions/materialize.py",
            "checkout",
            "--lab",
            scratch / "lab",
            "--task",
            row["task"],
            "--condition",
            row["arm"],
            "--dest",
            checkout,
        ]
    )
    ledger = [
        json.loads(x) for x in (trial / "trace/trace.jsonl").read_bytes().splitlines()
    ]
    start = ledger[0]
    workspace = Workspace(checkout, write_spec(start["allowed_writes"]))
    if workspace.head != start["head"]:
        raise ValueError("Reconstructed initial Git commit differs")
    edits = 0
    for event in ledger:
        if event["event"] != "tool_action":
            continue
        action = event["requested"]
        logged = event["seen_next_turn"]
        if action.get("op") not in {"write", "replace"} or "error" in logged:
            continue
        if workspace.apply(action) != logged["result"]:
            raise ValueError("Reconstructed edit differs")
        edits += 1
    changed = workspace.changes()
    witness = witnesses[key]
    if changed != ledger[-1]["changed_files"] or set(changed) != set(witness["files"]):
        raise ValueError("The reconstructed change set differs")
    for path in changed:
        if sha(checkout / path) != witness["files"][path]["sha256"]:
            raise ValueError("Reconstructed source bytes differ")
    return {
        "id": key,
        "task": row["task"],
        "edits": edits,
        "files": len(changed),
        "head": workspace.head,
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--evidence",
        type=Path,
        required=True,
        help="Extracted run package (contains audit, lab and raw)",
    )
    ap.add_argument(
        "--repo",
        type=Path,
        required=True,
        help="Existing local CCCC Git clone containing all three registered revisions",
    )
    ap.add_argument(
        "--scratch",
        type=Path,
        required=True,
        help="New or empty local directory for regenerated worktrees",
    )
    ap.add_argument(
        "--reprobe",
        action="store_true",
        help="Rebuild and execute the archived task probes with the frozen npm lock",
    )
    ap.add_argument("--jobs", type=int, default=3, choices=range(1, 7))
    args = ap.parse_args()
    evidence = args.evidence.resolve(strict=True)
    repo = args.repo.resolve(strict=True)
    scratch = args.scratch.resolve()
    if (
        scratch in evidence.parents
        or evidence in scratch.parents
        or scratch == evidence
    ):
        ap.error("Scratch must be separate from the extracted evidence")
    if scratch == repo or repo in scratch.parents:
        ap.error("Choose a scratch directory outside the source repository")
    scratch.mkdir(parents=True, exist_ok=True)
    if any(scratch.iterdir()):
        ap.error("Scratch must start empty")
    # Data and scripts may be supplied from an unpacked archive or a source checkout.
    audit = evidence / "audit"
    spec = audit / "eval/cases/spec.json"
    prereg = audit / "prereg-seal.json"
    allocation = evidence / "raw/allocation.json"
    registered = data(prereg)
    if sha(allocation) != registered["allocation_sha256"]:
        raise ValueError("Allocation hash mismatch")
    for path, digest in registered["registered_files"].items():
        if sha(audit / path) != digest:
            raise ValueError("Preregistered input changed: " + path)
    lab = scratch / "lab"
    run(
        [
            sys.executable,
            "-B",
            EVAL / "conditions/materialize.py",
            "prepare",
            "--repo",
            repo,
            "--local-snapshot",
            evidence / "lab/local-inputs.tar.gz",
            "--lab",
            lab,
        ]
    )
    if sha(lab / "manifest.json") != registered["condition_manifest_sha256"]:
        raise ValueError("Template manifest differs")
    matching_tree(lab / "available", evidence / "lab/available")
    matching_tree(lab / "contexts", evidence / "lab/contexts")
    rows = data(allocation)
    witnesses = data(evidence / "raw/checkout-witnesses.json")
    if len(rows) != 18 or {r["id"] for r in rows} != set(witnesses):
        raise ValueError("Incomplete evidence roster")
    with ThreadPoolExecutor(args.jobs) as pool:
        rebuilt = list(
            pool.map(lambda r: check_out(r, evidence, scratch, witnesses), rows)
        )
    print(
        f"Reconstructed and matched all edits in {len(rebuilt)} solver outputs",
        flush=True,
    )
    out = scratch / "recomputed"
    run(
        [
            sys.executable,
            "-B",
            EVAL / "reporting/report.py",
            "--allocation",
            allocation,
            "--trials",
            scratch / "trials",
            "--grades",
            evidence / "raw/grades-with-lock",
            "--lab",
            lab,
            "--out",
            out,
            "--spec",
            spec,
            "--prereg-seal",
            prereg,
        ]
    )
    compared = matching_tree(out, evidence / "raw/scorecard-final")
    checked = []
    if args.reprobe:
        first = next(r for r in rows if r["task"] == "membership")
        run(
            [
                sys.executable,
                "-B",
                "-c",
                "import sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from prepare_web_runtime import prepare;prepare(Path(sys.argv[2]),sys.argv[3],roster_path=Path(sys.argv[4]),trials=Path(sys.argv[5]))",
                EVAL / "grading",
                scratch,
                first["id"],
                evidence / "raw/anonymous-roster.json",
                scratch / "trials",
            ]
        )
        lock = scratch / "registered-web-deps/package-lock.json"
        if sha(lock) != sha(evidence / "raw/registered-web-deps/package-lock.json"):
            raise ValueError("Historical npm lock mismatch")
        compiler = scratch / "registered-web-deps/node_modules/.bin/rolldown"
        if not compiler.is_file():
            raise ValueError("The locked Rolldown executable is missing")

        def probe(row):
            key = row["id"]
            output = scratch / "rebuilt-artifacts" / key
            run(
                [
                    sys.executable,
                    "-B",
                    EVAL / "cases/probe.py",
                    row["task"],
                    scratch / "trials" / key / "checkout",
                    output,
                ],
                env={"CONTEXT_AUDIT_ROLLDOWN": str(compiler)},
            )
            old = data(
                evidence / "raw/grades-with-lock" / key / "objective/summary.json"
            )
            new = data(output / "summary.json")
            if any(
                new[field] != old[field]
                for field in ("task", "probes", "score", "max_score")
            ):
                raise ValueError("Objective result differs for " + key)
            return {
                "id": key,
                "score": new["score"],
                "max_score": new["max_score"],
                "verified_probes": len(new["probes"]),
            }

        with ThreadPoolExecutor(args.jobs) as pool:
            checked = list(pool.map(probe, rows))
    result = data(out / "scorecard.json")
    report = {
        "fresh_solver_or_judge_calls": 0,
        "reconstructed_solver_outputs": rebuilt,
        "identical_scorecard_files": compared,
        "objective_probe_rechecks": checked,
        "official_scorecard_sha256": compared["scorecard.json"],
        "solver": result["solver"],
        "judge": result["judge"],
        "selection": result["selection"],
        "medians": result["medians"],
    }
    (scratch / "replay-verification.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    )
    print(
        f"Matched {len(compared)} exact scorecard files and {len(checked)} independent executable objective rechecks",
        flush=True,
    )


if __name__ == "__main__":
    main()
