"""Eligibility of an immutable payload returned by the GitHub Actions API."""

import subprocess
from urllib.parse import parse_qs, urlsplit

import pytest
from scripts import find_release_candidate as candidates

REPO = "dweb-channel/4c"
SHA = "a" * 40
TAG = "v0.4.65"


def matches(runs, artifacts):
    # Only the remote GitHub API is a fixture. Use real selection and provenance checks.
    def api(endpoint):
        url = urlsplit(endpoint)
        if url.path == f"repos/{REPO}/actions/workflows/release.yml/runs":
            params = parse_qs(url.query)
            assert {k: params[k] for k in ("event", "status", "branch", "head_sha")} == {
                "event": ["workflow_dispatch"],
                "status": ["success"],
                "branch": ["main"],
                "head_sha": [SHA],
            }
            return {"workflow_runs": runs}
        assert url.path == f"repos/{REPO}/actions/runs/17/artifacts"
        return {"artifacts": artifacts}

    return candidates.find(api, REPO, "main", SHA, TAG)


def run_record(**changes):
    return {
        "id": 17,
        "status": "completed",
        "conclusion": "success",
        "event": "workflow_dispatch",
        "head_sha": SHA,
        "head_branch": "main",
        "path": ".github/workflows/release.yml",
        "repository": {"full_name": REPO},
        "head_repository": {"full_name": REPO},
        **changes,
    }


def artifacts():
    return [
        {"id": 29, "name": "cccc-release-candidate", "expired": False},
        {"id": 30, "name": f"cccc-verified-{TAG}-29", "expired": False},
    ]


def test_lookup_returns_only_the_immutable_payload_approved_by_the_three_verifiers():
    assert matches([run_record()], artifacts()) == (17, 29)


@pytest.mark.parametrize(
    "change",
    [
        {"head_sha": "b" * 40},
        {"head_branch": "other"},
        {"head_repository": {"full_name": "other/4c"}},
        {"repository": {"full_name": "other/4c"}},
        {"event": "pull_request"},
        {"conclusion": "failure"},
        {"status": "in_progress"},
        {"path": ".github/workflows/ci.yml"},
    ],
)
def test_other_sources_do_not_enable_promotion(change):
    assert not matches([run_record(**change)], artifacts())


@pytest.mark.parametrize(
    "case",
    [
        "missing-marker",
        "different-tag",
        "different-payload",
        "expired",
        "expired-marker",
        "duplicate",
        "no-run",
    ],
)
def test_unavailable_or_unverified_artifacts_take_the_normal_build_path(case):
    rows = artifacts()
    runs = [run_record()]
    if case == "missing-marker":
        rows.pop()
    elif case == "different-tag":
        rows[1]["name"] = "cccc-verified-v0.4.63-29"
    elif case == "different-payload":
        rows[0]["id"] = 41
    elif case == "expired":
        rows[0]["expired"] = True
    elif case == "expired-marker":
        rows[1]["expired"] = True
    elif case == "duplicate":
        rows.append({**rows[0], "id": 91})
    else:
        runs = []
    assert not matches(runs, rows)


def test_github_api_failure_is_a_cache_miss(monkeypatch, capsys):
    def unavailable(_):
        raise subprocess.TimeoutExpired("gh", 5)

    monkeypatch.setattr(candidates, "github_api", unavailable)
    assert candidates.main([REPO, "main", SHA, TAG]) == 0
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "building the tag" in captured.err


def test_lookup_outputs_the_run_and_artifact_id_to_actions(monkeypatch, capsys):
    responses = iter([{"workflow_runs": [run_record()]}, {"artifacts": artifacts()}])
    monkeypatch.setattr(candidates, "github_api", lambda _: next(responses))
    assert candidates.main([REPO, "main", SHA, TAG]) == 0
    assert capsys.readouterr().out.splitlines() == ["run_id=17", "artifact_id=29"]


def test_legacy_or_failed_runs_cannot_hide_a_later_verified_match():
    prior = run_record(id=16)

    def api(endpoint):
        if "workflows/release.yml/runs" in endpoint:
            return {"workflow_runs": [prior, run_record()]}
        if "/16/" in endpoint:
            return {"artifacts": artifacts()[:1]}
        return {"artifacts": artifacts()}

    assert candidates.find(api, REPO, "main", SHA, TAG) == (17, 29)
