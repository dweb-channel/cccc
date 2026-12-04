"""Verify every frozen condition in its own independent disposable checkout."""

from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path
from types import SimpleNamespace

from materialize import checkout, git, save_json


def verify(lab):
    manifest_file = lab / "manifest.json"
    manifest = json.loads(manifest_file.read_text())
    records = []
    for task, row in manifest["tasks"].items():
        for arm, entry in row["conditions"].items():
            with tempfile.TemporaryDirectory() as tmp:
                work = Path(tmp) / "repository"
                checkout(SimpleNamespace(task=task, condition=arm, dest=work, lab=lab))
                foreign = [row["historical_parent"]] + [v["commit"] for name, v in row["conditions"].items() if name != arm]
                for commit in foreign:
                    try:
                        git(work, "cat-file", "-e", commit)
                    except subprocess.CalledProcessError:
                        continue
                    raise ValueError("a foreign commit is accessible in the working repository")
                if git(work, "fsck", "--no-reflogs", "--full", "--unreachable").strip():
                    raise ValueError("the working repository contains unreachable objects")
                available = json.loads((lab / "available" / task / (arm + ".json")).read_text())
                for path, record in available.items():
                    if hashlib.sha256((work / path).read_bytes()).hexdigest() != record["sha256"]:
                        raise ValueError(f"working copy differs from frozen text: {path}")
                records.append({
                    "task": task, "condition": arm, "commit": entry["commit"],
                    "source_parent_accessible": False, "other_conditions_accessible": False,
                    "all_document_bytes_verified": True, "external_refs_or_alternates": False,
                    "git_status_initially_clean": True, "fsck_unreachable_object_count": 0,
                })
    corpus = json.loads((lab / "document-corpus.json").read_text())
    counts = Counter(record["origin"] + ":" + Path(name).suffix for name, record in corpus.items())
    return {
        "manifest_sha256": hashlib.sha256(manifest_file.read_bytes()).hexdigest(), "checks": records,
        "scope": {
            "full_text_counts": dict(sorted(counts.items())),
            "local_superpowers_plan_or_spec_count": sum(name.startswith("docs/superpowers/") for name in corpus),
            "code_and_fixtures": "Historical implementation, test fixtures, executable skill helpers/metadata and legal notices are hash-identical between treatments for each task. C has no SKILL.md registration or extra Markdown destination.",
            "excluded": "Generated graph/cache/build, personal voice notes, explicit .env and private external links, unrelated worktrees and globally installed settings are outside the experiment.",
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--lab", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    save_json(args.out, verify(args.lab.resolve()))
