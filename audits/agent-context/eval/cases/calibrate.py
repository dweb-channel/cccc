#!/usr/bin/env python3
"""Check the hidden probe against four real Git snapshots before experimental trials."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import subprocess
import sys
import tempfile

CASES = Path(__file__).resolve().parent
REVISIONS = {
    "membership": {"parent":"ee55d95a49c2f517ec565686d816b9619fb95448", "reference":"5048f46aa45973e86bc80995e12210b64792214c"},
    "archive": {"parent":"d539b3243034f9b794b13de6d4ce350788da3bfd", "reference":"eb221c4ff3cdf1d9bd80e96b785c9a0c1c3cb9fb"},
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repository",type=Path)
    parser.add_argument("output",type=Path)
    options = parser.parse_args()
    repository = options.repository.resolve()
    output = options.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    result = {}
    for slug, states in REVISIONS.items():
        peers = {}
        for state, revision in states.items():
            with tempfile.TemporaryDirectory() as workspace:
                checkout = Path(workspace) / "checkout"
                checkout.mkdir()
                with subprocess.Popen(
                    ["git","-C",str(repository),"archive",revision], stdout=subprocess.PIPE,
                ) as archive:
                    unpack = subprocess.run(["tar","xf","-"],cwd=checkout,stdin=archive.stdout)
                    if archive.wait() or unpack.returncode:
                        raise RuntimeError(f"Could not materialize {revision}")
                artifact_dir = output / slug / state
                subprocess.run([sys.executable,CASES/"probe.py",slug,checkout,artifact_dir],check=True)
                summary = json.loads((artifact_dir/"summary.json").read_text())
                peers[state] = {"revision":revision, "score":summary["score"], "probes":summary["probes"]}
        if peers["reference"]["score"] != 16 or peers["parent"]["score"] >= 16:
            raise SystemExit(f"Insufficient sensitivity for {slug}: {peers}")
        result[slug] = peers
    (output/"calibration.json").write_text(json.dumps(result,indent=2)+"\n")


if __name__ == "__main__":
    main()
