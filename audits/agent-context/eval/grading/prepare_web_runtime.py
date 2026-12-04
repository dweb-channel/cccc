"""Install the sampled Web project's locked runtime outside all solver checkouts."""

import argparse
import hashlib
import json
import shutil
import subprocess
from pathlib import Path


def prepare(study, sample, *, roster_path=None, trials=None):
    roster = json.loads((roster_path or study / "anonymous-roster.json").read_text())
    if {"id": sample, "task": "membership"} not in roster:
        raise ValueError("Choose a membership checkout listed in the sealed roster")
    checkout = (trials or study / "trials") / sample / "checkout"
    target = study / "registered-web-deps"
    target.mkdir(exist_ok=True)
    hashes = {}
    for name in ("package.json", "package-lock.json"):
        archive = subprocess.check_output(
            ["git", "-C", str(checkout), "show", f"HEAD:web/{name}"]
        )
        path = target / name
        if path.exists() and path.read_bytes() != archive:
            raise ValueError(f"Dependency identity differs for {name}")
        path.write_bytes(archive)
        hashes[name] = hashlib.sha256(archive).hexdigest()
    modules = target / "node_modules"
    link = study / "node_modules"
    if link.is_symlink() and link.resolve() != modules.resolve():
        raise ValueError(
            "An unrelated package tree already exists at the evaluation root"
        )
    if link.exists() and not link.is_symlink():
        raise ValueError("The evaluation root already has a package directory")
    subprocess.run(
        [
            shutil.which("npm") or "npm",
            "ci",
            "--offline",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
        ],
        cwd=target,
        check=True,
    )
    if not link.is_symlink():
        link.symlink_to(modules, target_is_directory=True)
    print(json.dumps(hashes, sort_keys=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt_root", type=Path)
    parser.add_argument("opaque_membership_id")
    args = parser.parse_args()
    prepare(args.receipt_root.resolve(strict=True), args.opaque_membership_id)


if __name__ == "__main__":
    main()
