"""Seal every anonymous packet before an isolated judge sees the first one."""

import argparse
import concurrent.futures
import hashlib
import json
import os
import random
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from prepare_web_runtime import prepare as prepare_web_runtime


HERE = Path(__file__).resolve().parent
EVAL = HERE.parent


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def dump_once(path, body):
    with path.open("x", encoding="utf-8") as stream:
        json.dump(body, stream, ensure_ascii=False, indent=2)
        stream.write("\n")


def in_parallel(items, action, jobs):
    with concurrent.futures.ThreadPoolExecutor(max_workers=jobs) as pool:
        for count, _ in enumerate(pool.map(action, items), 1):
            print(f"{action.__name__} {count}/{len(items)}", flush=True)


def prepare(args):
    # This process receives task names, never arms, scores, notes or assignments.
    cases = json.loads(args.roster.read_text())
    if len(cases) != 18 or any(set(row) != {"id", "task"} for row in cases):
        raise ValueError("Expected an opaque 18-item roster")
    if len({row["id"] for row in cases}) != len(cases):
        raise ValueError("Duplicate opaque ID")
    if any(row["task"] not in ("archive", "membership") for row in cases):
        raise ValueError("Unregistered task")
    membership_sample = next(row["id"] for row in cases if row["task"] == "membership")
    prepare_web_runtime(
        args.trials.resolve().parent,
        membership_sample,
        roster_path=args.roster,
        trials=args.trials,
    )

    def make_packet(row):
        root = args.trials / row["id"]
        summary = json.loads((root / "trace/summary.json").read_text())
        if summary["status"] == "provider_error" or summary["models_reported"] != [
            "claude-sonnet-5-5"
        ]:
            raise ValueError("Unresolved model transport")
        subprocess.run(
            [
                sys.executable,
                "-B",
                str(HERE / "grade.py"),
                "--slug",
                row["task"],
                "--checkout",
                str(root / "checkout"),
                "--dest",
                str(args.grades / row["id"]),
                "--spec",
                str(EVAL / "cases/spec.json"),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )

    in_parallel(cases, make_packet, args.jobs)
    packets = {
        row["id"]: digest(args.grades / row["id"] / "blind/submission.json")
        for row in cases
    }
    dump_once(
        args.grades / "packets-sealed.json",
        {
            "at": datetime.now(timezone.utc).isoformat(),
            "packets": packets,
        },
    )


def judge(args):
    packets = json.loads((args.grades / "packets-sealed.json").read_text())["packets"]
    if len(packets) != 18:
        raise ValueError("Missing sealed packet")
    schedule = sorted(packets)
    random.SystemRandom().shuffle(schedule)
    dump_once(args.grades / "judge-order.json", schedule)

    def judge_packet(key):
        root = args.grades / key
        if digest(root / "blind/submission.json") != packets[key]:
            raise ValueError("Anonymous packet differs from its seal")
        subprocess.run(
            [
                sys.executable,
                "-B",
                str(HERE / "judge.py"),
                "--bundle",
                str(root / "blind"),
                "--out",
                str(root / "judgment"),
                "--model",
                "claude-opus-5-5",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )

    in_parallel(schedule, judge_packet, args.jobs)
    decisions = {}
    for key in schedule:
        path = args.grades / key / "judgment"
        decisions[key] = {
            f.name: digest(f) for f in sorted(path.iterdir()) if f.is_file()
        }
    dump_once(
        args.grades / "judgments-sealed.json",
        {
            "at": datetime.now(timezone.utc).isoformat(),
            "decisions": decisions,
        },
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True)
    first = commands.add_parser("prepare")
    first.set_defaults(action=prepare)
    first.add_argument("--trials", type=Path, required=True)
    first.add_argument("--roster", type=Path, required=True)
    last = commands.add_parser("judge")
    last.set_defaults(action=judge)
    for child in (first, last):
        child.add_argument("--grades", type=Path, required=True)
        child.add_argument("--jobs", type=int, choices=range(1, 7), default=3)
    args = parser.parse_args()
    args.grades.mkdir(parents=True, exist_ok=True)
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    args.action(args)


if __name__ == "__main__":
    main()
