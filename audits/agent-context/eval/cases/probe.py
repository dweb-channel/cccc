#!/usr/bin/env python3
"""Build and probe one anonymous submission; no provider or repository history is used to grade it."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

sys.dont_write_bytecode = True
import archive_probes

HERE = Path(__file__).resolve().parent
CONFIG = json.loads((HERE / "spec.json").read_text())["cases"]


def resolve_bundler(checkout):
    override = os.environ.get("CONTEXT_AUDIT_ROLLDOWN")
    if override:
        candidates = [Path(override)]
    else:
        # Worktrees share the project's installed compiler. Never install dependencies per trial.
        candidates = [checkout / "web/node_modules/.bin/rolldown"]
        common = subprocess.run(
            ["git", "-C", str(HERE), "rev-parse", "--path-format=absolute", "--git-common-dir"],
            capture_output=True, text=True,
        )
        if common.returncode == 0:
            candidates.append(Path(common.stdout.strip()).parent / "web/node_modules/.bin/rolldown")
        if command := shutil.which("rolldown"):
            candidates.append(Path(command))
    for path in candidates:
        if path.is_file() and os.access(path, os.X_OK):
            return path
    raise RuntimeError("Install the repository's web dependencies or set CONTEXT_AUDIT_ROLLDOWN to its rolldown executable.")


def membership(checkout, artifacts):
    compiler = resolve_bundler(checkout)
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Missing Node.js for the built artifact")
    bundle = artifacts / "task-conversation.mjs"
    observations = artifacts / "membership-observations.json"
    source = "web/src/features/taskView/taskConversationModel.ts"
    env = {"PATH":os.environ.get("PATH",os.defpath),"TZ":"UTC","NO_COLOR":"1"}
    build = subprocess.run([compiler,source,"--format","esm","--platform","node","--file",bundle],
                           cwd=checkout, capture_output=True, text=True, env=env, timeout=45)
    if build.returncode:
        return {"probes":dict.fromkeys(CONFIG["membership"]["probes"],False),
                "artifact_summary":{"build":"TypeScript compilation failed","diagnostic": "no JavaScript artifact"}}
    try:
        runner = subprocess.run([node,HERE/"membership-probe.mjs",bundle,observations],
                                capture_output=True,text=True,cwd=artifacts,env=env,timeout=12)
    except subprocess.TimeoutExpired:
        return {"probes":dict.fromkeys(CONFIG["membership"]["probes"],False),
                "artifact_summary":{"build":"compiled","execution":"timed out during probe; no complete observation"}}
    if runner.returncode or not observations.is_file():
        return {"probes":dict.fromkeys(CONFIG["membership"]["probes"],False),
                "artifact_summary":{"build":"compiled","execution":"runner could not complete the public entry points"}}
    return json.loads(observations.read_text())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("slug",choices=sorted(CONFIG))
    parser.add_argument("checkout",type=Path)
    parser.add_argument("artifact_dir",type=Path)
    args = parser.parse_args()
    checkout = args.checkout.resolve(strict=True)
    artifacts = args.artifact_dir.resolve()
    if checkout == artifacts or checkout in artifacts.parents:
        parser.error("Put hidden probes and artifact outputs outside the submission checkout")
    artifacts.mkdir(parents=True, exist_ok=True)
    if any(artifacts.iterdir()):
        parser.error("Use a new or empty directory for each probe run")
    observed = membership(checkout,artifacts) if args.slug == "membership" else archive_probes.run(checkout,artifacts)
    expected = CONFIG[args.slug]["probes"].keys()
    groups = observed["probes"]
    if groups.keys() != expected or any(type(x) is not bool for x in groups.values()):
        raise RuntimeError("Incomplete or malformed probe record")
    report = {
        "task":args.slug, "probes":groups, "score":2*sum(groups.values()), "max_score":16,
        "artifact_summary":observed["artifact_summary"],
    }
    (artifacts/"summary.json").write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n")
    print(json.dumps({"task":args.slug,"score":report["score"],"max_score":16,"probes":groups}))


if __name__ == "__main__":
    main()
