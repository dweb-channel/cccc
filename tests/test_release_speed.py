"""Contracts at the cache, GitHub run and artifact boundaries."""

import json
import shlex
import os
from pathlib import Path
import subprocess

from scripts import find_release_candidate as candidates

import yaml

ROOT = Path(__file__).resolve().parents[1]
REPO = "dweb-channel/4c"
SHA = "a" * 40
TAG = "v0.4.65"
TARGETS = {
    "x86_64-unknown-linux-gnu": ("rust-dist", "build-linux"),
    "x86_64-pc-windows-msvc": ("windows-installer", "build-desktop"),
    "aarch64-apple-darwin": ("macos-release-cache", "build-desktop"),
}


def workflow(name):
    return yaml.load((ROOT / ".github/workflows" / f"{name}.yml").read_text(), Loader=yaml.BaseLoader)


def cache_keys(job, job_id, target):
    matrix = next(
        (
            m
            for m in job.get("strategy", {}).get("matrix", {}).get("include", [])
            if m["target"] == target
        ),
        {},
    )
    keys = set()
    for step in job["steps"]:
        if step.get("uses") != "Swatinem/rust-cache@v2":
            continue
        args = step.get("with", {})
        # rust-cache v2 selects shared-key INSTEAD OF its key/job-id pair.
        value = args.get("shared-key") or f"{args.get('key', '')}-{job_id}"
        for field, replacement in matrix.items():
            value = value.replace("${{ matrix." + field + " }}", replacement)
        keys.add(value)
    return keys


def build_recipe(job, target):
    for step in job["steps"]:
        for command in step.get("run", "").replace("\\\n", " ").splitlines():
            if command.strip().startswith("cargo build "):
                argv = shlex.split(command.replace("${{ matrix.target }}", target))
                feature = argv[argv.index("--features") + 1] if "--features" in argv else ""
                built_target = argv[argv.index("--target") + 1] if "--target" in argv else None
                return (
                    "--release" in argv,
                    "--locked" in argv,
                    feature.split("/")[-1],
                    built_target,
                    step.get("env", {}),
                )
    raise AssertionError("missing native build")


def test_default_branch_produces_a_compatible_cache_for_every_release_target():
    nightly_jobs = workflow("nightly")["jobs"]
    release_jobs = workflow("release")["jobs"]

    def rust(job):
        return next(
            step["uses"]
            for step in job["steps"]
            if step.get("uses", "").startswith("dtolnay/rust-toolchain@")
        )

    for target, (writer, reader) in TARGETS.items():
        nightly, release = nightly_jobs[writer], release_jobs[reader]
        producer = cache_keys(nightly, writer, target)
        assert len(producer) == 1 and producer == cache_keys(release, reader, target)
        assert target in next(iter(producer)), "the effective key must namespace the target"
        os_name = release["runs-on"]
        if "matrix" in os_name:
            os_name = next(
                row["os"] for row in release["strategy"]["matrix"]["include"] if row["target"] == target
            )
        assert (nightly["runs-on"], nightly.get("container")) == (
            os_name,
            release.get("container"),
        )

        assert rust(nightly) == rust(release)
        writer_recipe, reader_recipe = (
            build_recipe(nightly, target),
            build_recipe(release, target),
        )
        assert (
            writer_recipe[:4]
            == reader_recipe[:4]
            == (True, True, "standalone", None if reader == "build-linux" else target)
        )
        if target.endswith("apple-darwin"):
            assert (
                writer_recipe[-1]["MACOSX_DEPLOYMENT_TARGET"]
                == reader_recipe[-1]["MACOSX_DEPLOYMENT_TARGET"]
                == "11.0"
            )


def test_official_build_is_explicit_and_version_bound(tmp_path):
    from scripts.check_release_versions import (
        _canonical,
        _manifest_version,
        _rust_identity,
    )

    version = "v" + _canonical(_rust_identity(_manifest_version(ROOT)))
    command = next(
        s["run"]
        for s in workflow("release")["jobs"]["web"]["steps"]
        if s.get("name") == "Verify shared release identity"
    )
    # The real identity checker reads the checkout. Only the future notes/output are fixtures.
    # Run the real checker against the repository manifests from this disposable directory.
    (tmp_path / "scripts").mkdir()
    checker = ROOT / "scripts/check_release_versions.py"
    (tmp_path / "scripts/check_release_versions.py").write_text(
        f"import runpy; runpy.run_path({str(checker)!r}, run_name='__main__')\n"
    )
    notes = tmp_path / "docs" / "release"
    notes.mkdir(parents=True)
    (notes / f"{version}_release_notes.md").write_text("release notes")
    cases = [
        (REPO, "refs/heads/main", "version", "1"),
        (REPO, "refs/heads/main", "", "0"),
        (REPO, "refs/heads/topic", "", "0"),
        ("other/4c", "refs/heads/main", "version", None),
        (REPO, "refs/heads/topic", "version", None),
        (REPO, "refs/heads/main", "v999.0.0", None),
        (REPO, "tag", "version", None),
        (REPO, "tag", "", "1"),
        ("other/4c", "tag", "", "0"),
    ]
    failures = []
    for index, (repo, ref, requested, expected) in enumerate(cases):
        tag = ref == "tag"
        source = f"refs/tags/{version}" if tag else ref
        output = tmp_path / f"out-{index}"
        env = {
            **os.environ,
            "GITHUB_REF": source,
            "GITHUB_REF_TYPE": "tag" if tag else "branch",
            "GITHUB_REF_NAME": version if tag else ref.rsplit("/", 1)[-1],
            "GITHUB_REPOSITORY": repo,
            "GITHUB_OUTPUT": str(output),
            "GITHUB_EVENT_NAME": "workflow_dispatch",
            "DEFAULT_REF": "refs/heads/main",
            "CANDIDATE_TAG": version if requested == "version" else requested,
        }
        result = subprocess.run(
            ["bash", "-e", "-o", "pipefail", "-c", command],
            cwd=tmp_path,
            env=env,
            capture_output=True,
            text=True,
        )
        actual = output.read_text().strip() if output.exists() else None
        wanted = f"release_artifact={expected}" if expected is not None else None
        if (result.returncode == 0, actual) != (expected is not None, wanted):
            failures.append((repo, ref, requested, result.returncode, actual, result.stderr))
    assert not failures, failures


def test_publish_condition_requires_verified_bytes_and_an_uncancelled_tag():
    release = workflow("release")["jobs"]
    expression = release["publish"]["if"].strip().removeprefix("${{").removesuffix("}}").strip()
    # This predicate uses only boolean/equality operators and startsWith, common to JS
    # and Actions. Evaluate the actual workflow expression over the job outcomes.
    cases = [
        ("refs/tags/v1", "success", "", "success", "success", False, True),
        ("refs/tags/v1", "success", "29", "skipped", "skipped", False, True),
        ("refs/heads/main", "success", "29", "skipped", "skipped", False, False),
        ("refs/heads/main", "success", "", "success", "success", False, False),
        ("refs/tags/v1", "success", "", "success", "failure", False, False),
        ("refs/tags/v1", "success", "", "skipped", "skipped", False, False),
        ("refs/tags/v1", "failure", "29", "skipped", "skipped", False, False),
        ("refs/tags/v1", "success", "29", "skipped", "skipped", True, False),
    ]
    js = """
    const fs=require('node:fs'), vm=require('node:vm');
    const {expression,cases}=JSON.parse(fs.readFileSync(0,'utf8'));
    const actual=cases.map(([ref,web,id,prepare,verify,cancel])=>vm.runInNewContext(expression,{
      github:{ref},needs:{web:{result:web,outputs:{reuse_artifact:id}},prepare:{result:prepare},verify:{result:verify}},
      startsWith:(s,p)=>s.toLowerCase().startsWith(p.toLowerCase()),cancelled:()=>cancel,
    }));
    process.stdout.write(JSON.stringify(actual));
    """
    result = subprocess.run(
        ["node", "-e", js],
        input=json.dumps({"expression": expression, "cases": cases}),
        text=True,
        capture_output=True,
        check=True,
    )
    assert json.loads(result.stdout) == [c[-1] for c in cases]
    assert release["publish"]["permissions"] == {"actions": "read", "contents": "write"}
    assert [
        name for name, job in release.items() if job.get("permissions", {}).get("contents") == "write"
    ] == ["publish"]


def test_moved_tag_stops_publication_before_upload(tmp_path):
    local_vars = subprocess.check_output(["git", "rev-parse", "--local-env-vars"], text=True).splitlines()
    env = {key: value for key, value in os.environ.items() if key not in local_vars}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")

    def git(*args):
        subprocess.run(["git", *args], cwd=tmp_path, env=env, check=True, capture_output=True)

    git("init", "-q")
    git("config", "user.name", "Release fixture")
    git("config", "user.email", "release@example.invalid")
    git("commit", "--allow-empty", "-qm", "candidate")
    git("tag", "v1-lightweight")
    git("tag", "-a", "v1-annotated", "-m", "candidate")
    git("remote", "add", "origin", tmp_path.as_uri())
    command = next(
        s["run"]
        for s in workflow("release")["jobs"]["publish"]["steps"]
        if s.get("name") == "Confirm the remote tag still names this checkout"
    )

    def check(tag):
        return subprocess.run(
            ["bash", "-e", "-c", command],
            cwd=tmp_path,
            env={**env, "GITHUB_REF": f"refs/tags/{tag}"},
            capture_output=True,
        ).returncode

    tags = ("v1-lightweight", "v1-annotated")
    assert [check(tag) for tag in tags] == [0, 0]
    git("commit", "--allow-empty", "-qm", "different checkout")
    for tag in tags:
        assert check(tag) != 0, tag


def test_marker_is_bound_to_the_payload_id_downloaded_by_all_installers(tmp_path):
    jobs = workflow("release")["jobs"]
    upload = next(
        s for s in jobs["prepare"]["steps"] if s.get("with", {}).get("name") == candidates.PAYLOAD
    )
    assert (
        jobs["prepare"]["outputs"]["artifact_id"]
        == "${{ steps." + upload["id"] + ".outputs.artifact-id }}"
    )
    download = next(
        s["with"] for s in jobs["verify"]["steps"] if "download-artifact" in s.get("uses", "")
    )
    assert (
        download["artifact-ids"] == "${{ needs.prepare.outputs.artifact_id }}"
        and download["digest-mismatch"] == "error"
    )
    marker = jobs["stage"]["steps"][0]
    assert marker["env"]["ARTIFACT_ID"] == download["artifact-ids"]
    subprocess.run(
        ["bash", "-e", "-c", marker["run"]],
        cwd=tmp_path,
        env={**os.environ, "TAG": TAG, "GITHUB_SHA": SHA, "ARTIFACT_ID": "29"},
        check=True,
    )
    receipt = jobs["stage"]["steps"][1]["with"]
    assert (tmp_path / receipt["path"]).read_text().split() == [TAG, SHA, "29"]
    name = (
        receipt["name"]
        .replace("${{ inputs.candidate_tag }}", TAG)
        .replace(download["artifact-ids"], "29")
    )
    verified = [
        {"name": candidates.PAYLOAD, "id": 29, "expired": False},
        {"name": name, "id": 30, "expired": False},
    ]
    assert candidates.verified_payload(verified, TAG) == 29
    publication = next(
        s["with"] for s in jobs["publish"]["steps"] if "download-artifact" in s.get("uses", "")
    )
    assert (
        publication["artifact-ids"]
        == "${{ needs.web.outputs.reuse_artifact || needs.prepare.outputs.artifact_id }}"
    )
    assert publication["run-id"] == "${{ needs.web.outputs.reuse_run || github.run_id }}"
    assert publication["digest-mismatch"] == "error"


def test_missing_payload_id_fails_the_producer_instead_of_downloading_every_artifact():
    step = next(
        s
        for s in workflow("release")["jobs"]["prepare"]["steps"]
        if s.get("name") == "Require an immutable payload ID"
    )
    expected = {"24": True, "": False, "0": False, "bogus": False}
    actual = {
        value: subprocess.run(
            ["bash", "-e", "-c", step["run"]], env={**os.environ, "PAYLOAD_ID": value}
        ).returncode == 0
        for value in expected
    }
    assert actual == expected
