#!/usr/bin/env python3
"""Check the direct internal crate boundaries of CCCC's wire types and core."""

import argparse
import json
from pathlib import Path
import subprocess
import sys


# Use member directories: cccc-cli's package name is cccc, and callers can alias
# dependencies. Cargo resolves names, workspace inheritance and target tables.
# region forbidden-crate-edges
FORBIDDEN = {
    "cccc-contracts": {"cccc-cli", "cccc-web", "cccc-mcp", "cccc-daemon"},
    "cccc-core": {"cccc-cli", "cccc-web"},
}
# endregion forbidden-crate-edges


def violations(root: Path) -> list[str]:
    metadata = subprocess.run(
        ["cargo", "metadata", "--manifest-path", str(root / "Cargo.toml"),
         "--format-version", "1", "--no-deps", "--locked", "--offline"],
        capture_output=True, text=True, check=True,
    )
    workspace = json.loads(metadata.stdout)
    directory = Path(workspace["workspace_root"]) / "crates"
    packages = {
        Path(package["manifest_path"]).parent.resolve(): package for package in workspace["packages"]
    }
    result = []
    for owner, forbidden in FORBIDDEN.items():
        package = packages.get((directory / owner).resolve())
        if package is None:
            continue
        targets = {(directory / name).resolve(): name for name in forbidden}
        for dependency in package["dependencies"]:
            path = dependency.get("path")
            target = targets.get(Path(path).resolve()) if path else None
            if target:
                kind = dependency.get("kind") or "normal"
                cfg = dependency.get("target") or "all targets"
                name = dependency.get("rename") or dependency["name"]
                result.append(f"{owner} -> {target} ({kind}, {cfg}, {name})")
    return sorted(result)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    try:
        errors = violations(args.root)
    except subprocess.CalledProcessError as error:
        print(error.stderr.strip(), file=sys.stderr)
        return 2
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 2
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print("OK: CCCC direct crate boundaries")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
