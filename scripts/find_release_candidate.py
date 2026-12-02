"""Find the immutable, previously verified payload for a tag, or use the normal build."""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Callable
from urllib.parse import urlencode

Api = Callable[[str], dict]
PAYLOAD = "cccc-release-candidate"


def verified_payload(artifacts: list[dict], tag: str) -> int | None:
    available = [a for a in artifacts if a.get("expired") is False]
    payloads = [
        a["id"]
        for a in available
        if a.get("name") == PAYLOAD and type(a.get("id")) is int and a["id"] > 0
    ]
    if len(payloads) != 1:
        return None
    payload_id = payloads[0]
    # The staging job creates this marker only after all three installer jobs pass.
    if any(a.get("name") == f"cccc-verified-{tag}-{payload_id}" for a in available):
        return payload_id
    return None


def find(api: Api, repo: str, branch: str, sha: str, tag: str) -> tuple[int, int] | None:
    query = urlencode(
        {
            "branch": branch,
            "head_sha": sha,
            "event": "workflow_dispatch",
            "status": "success",
            "per_page": 10,
        }
    )
    endpoint = f"repos/{repo}/actions"
    runs = api(f"{endpoint}/workflows/release.yml/runs?{query}")["workflow_runs"]
    for run in runs:
        run_id = run.get("id")
        if not (
            type(run_id) is int
            and run_id > 0
            and run.get("event") == "workflow_dispatch"
            and run.get("status") == "completed"
            and run.get("conclusion") == "success"
            and run.get("head_sha") == sha
            and run.get("head_branch") == branch
            and run.get("path") == ".github/workflows/release.yml"
            and (run.get("repository") or {}).get("full_name") == repo
            and (run.get("head_repository") or {}).get("full_name") == repo
        ):
            continue
        rows = api(f"{endpoint}/runs/{run_id}/artifacts?per_page=100")["artifacts"]
        payload_id = verified_payload(rows, tag)
        if payload_id is not None:
            return run_id, payload_id
    return None


def github_api(endpoint: str) -> dict:
    result = subprocess.run(
        ["gh", "api", "--method", "GET", endpoint],
        check=True,
        capture_output=True,
        timeout=5,
    )
    return json.loads(result.stdout)


def main(args: list[str]) -> int:
    repo, branch, sha, tag = args
    try:
        candidate = find(github_api, repo, branch, sha, tag)
    except (
        OSError,
        subprocess.SubprocessError,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
    ):
        print("Could not confirm a staged release; building the tag.", file=sys.stderr)
        return 0
    if candidate:
        run_id, artifact_id = candidate
        print(f"run_id={run_id}\nartifact_id={artifact_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
