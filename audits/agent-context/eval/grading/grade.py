#!/usr/bin/env python3
"""Build an anonymous review packet and a separate objective score from a closed submission."""

import argparse
import json
from pathlib import Path
import subprocess
import sys

from blind_patch import PROVENANCE_NOTE, anonymous_patch, redactor
from products import conversational_view, packaging_view


def scrub_views(value, redact):
    if isinstance(value, str):
        return "\n".join(
            "[redacted provenance]" if PROVENANCE_NOTE.match(line) else redact(line)
            for line in value.split("\n")
        )
    if isinstance(value, list):
        return [scrub_views(item, redact) for item in value]
    if isinstance(value, dict):
        return {redact(key): scrub_views(item, redact) for key, item in value.items()}
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--slug", required=True, choices=("archive", "membership"))
    parser.add_argument("--checkout", required=True, type=Path)
    parser.add_argument("--dest", required=True, type=Path)
    parser.add_argument("--spec", required=True, type=Path)
    parser.add_argument(
        "--base",
        default="HEAD",
        help="Pre-solution revision when the solution itself was committed",
    )
    args = parser.parse_args()
    checkout = args.checkout.resolve(strict=True)
    dest = args.dest.resolve()
    spec_path = args.spec.resolve(strict=True)
    if checkout == dest or checkout in dest.parents or checkout in spec_path.parents:
        parser.error(
            "The evaluator and all artifacts must live outside the submission checkout"
        )
    dest.mkdir(parents=True, exist_ok=True)
    if any(dest.iterdir()):
        parser.error("--dest must be a new or empty directory")
    spec = json.loads(spec_path.read_text())
    case = spec["cases"][args.slug]
    redact = redactor(checkout, dest)
    patch = anonymous_patch(checkout, case["write_paths"], redact, base=args.base)
    objective_dir = dest / "objective"
    product_dir = dest / "product"
    blind_dir = dest / "blind"
    product_dir.mkdir()
    blind_dir.mkdir()
    subprocess.run(
        [
            sys.executable,
            "-B",
            str(spec_path.parent / "probe.py"),
            args.slug,
            str(checkout),
            str(objective_dir),
        ],
        capture_output=True,
        check=True,
        timeout=180,
    )
    if args.slug == "membership":
        product = conversational_view(objective_dir, product_dir, redact)
    else:
        product = packaging_view(checkout, product_dir)
    judges = spec["scoring"]["judge"]["criteria"]
    if len(judges) != 4:
        raise ValueError("Expected the pre-registered four qualitative criteria")
    blind = {
        "task": case["prompt"],
        "criteria": [
            {"id": f"Q{index}", "criterion": criterion}
            for index, criterion in enumerate(judges, 1)
        ],
        "patch": patch,
        "product": scrub_views(product, redact),
    }
    staging = blind_dir / ".submission.tmp"
    staging.write_text(json.dumps(blind, ensure_ascii=False, indent=2) + "\n")
    staging.replace(blind_dir / "submission.json")
    print("Prepared blind/submission.json and objective/summary.json")


if __name__ == "__main__":
    main()
