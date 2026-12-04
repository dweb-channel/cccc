"""Execute a sealed allocation. Candidate code and traces stay outside the repository."""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path


EVAL = Path(__file__).resolve().parent


def verify_seal(allocation):
    seal = json.loads((EVAL.parent / "prereg-seal.json").read_text())
    if hashlib.sha256(allocation.read_bytes()).hexdigest() != seal["allocation_sha256"]:
        raise ValueError("The allocation does not match the preregistration")
    for name, expected in seal["registered_files"].items():
        if hashlib.sha256((EVAL.parent / name).read_bytes()).hexdigest() != expected:
            raise ValueError(f"Preregistered file changed: {name}")
    return seal


def run_trial(row, lab, receipts, cases, model):
    trial = receipts / row["id"]
    trial.mkdir()
    checkout = trial / "checkout"
    task = row["task"]
    subprocess.run(
        [
            sys.executable, "-B", str(EVAL / "conditions/materialize.py"), "checkout",
            "--lab", str(lab), "--task", task, "--condition", row["arm"],
            "--dest", str(checkout),
        ],
        check=True, stdout=subprocess.DEVNULL,
    )
    prompt = trial / "request.txt"
    prompt.write_text(cases[task]["prompt"] + "\n")
    cmd = [
        sys.executable, "-B", str(EVAL / "runner/run.py"), "--checkout", str(checkout),
        "--context-file", str(lab / "contexts" / task / (row["arm"] + ".json")),
        "--task-file", str(prompt), "--allowed-writes", json.dumps(cases[task]["write_paths"]),
        "--out", str(trial / "trace"), "--model", model, "--turns", "9",
        "--timeout", "180", "--effort", "medium",
    ]
    start = time.monotonic()
    with (trial / "driver.log").open("wb") as log:
        completed = subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT)
    result_file = trial / "trace/summary.json"
    result = json.loads(result_file.read_text()) if result_file.is_file() else {}
    receipt = {
        "id": row["id"],
        "returncode": completed.returncode,
        "status": result.get("status", "driver_error"),
        "models_reported": result.get("models_reported", []),
        "rounds": result.get("rounds"),
        "elapsed_seconds": round(time.monotonic() - start, 2),
    }
    (trial / "execution.json").write_text(json.dumps(receipt, indent=2) + "\n")
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--allocation", type=Path, required=True)
    parser.add_argument("--lab", type=Path, required=True)
    parser.add_argument("--receipts", type=Path, required=True)
    parser.add_argument("--jobs", type=int, choices=range(1, 7), default=3)
    args = parser.parse_args()
    seal = verify_seal(args.allocation)
    if hashlib.sha256((args.lab / "manifest.json").read_bytes()).hexdigest() != seal["condition_manifest_sha256"]:
        raise ValueError("Condition templates changed after the seal")
    rows = json.loads(args.allocation.read_text())
    cases = json.loads((EVAL / "cases/spec.json").read_text())["cases"]
    receipts = args.receipts.resolve()
    if receipts.exists() and any(receipts.iterdir()):
        parser.error("Choose a new or empty receipt directory")
    receipts.mkdir(parents=True, exist_ok=True)
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        work = {
            pool.submit(run_trial, row, args.lab.resolve(), receipts, cases, seal["solver"]): row["id"]
            for row in rows
        }
        for future in as_completed(work):
            print(json.dumps(future.result()), flush=True)


if __name__ == "__main__":
    main()
