#!/usr/bin/env python3
"""Allowlist published research evidence and seal each package with a per-member checksum."""

from __future__ import annotations

import argparse
import csv
from collections import Counter
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile

from archive_evidence import Scanner, digest, safe_name, verify_package

RUN = "agent-context-run-evidence.tar.gz"
INVENTORY = "agent-context-inventory-evidence.tar.gz"
SEMANTICS = "agent-context-semantic-evidence.tar"
SCORE = (
    "file-exposure.csv",
    "file-summary.csv",
    "injection.csv",
    "never-opened.csv",
    "retention.csv",
    "scorecard.json",
    "scorecard.md",
    "tools.csv",
)
JUDGE = ("request.json", "grade.json", "system.txt", "prompt.txt", "provider.json")
AREAS = {
    "runner": [
        "run.py",
        "test_host_identity.py",
        "backend.py",
        "test_runner.py",
        "workspace.py",
    ],
    "conditions": [
        "corpus.py",
        "materialize.py",
        "verify.py",
        "test_materialize.py",
        "verified.json",
        "frozen.json",
        "available-a.json",
    ],
    "cases": [
        "archive_probes.py",
        "calibrate.py",
        "membership-probe.mjs",
        "probe.py",
        "spec.json",
        "calibration/calibration.json",
    ],
    "grading": [
        "blind_patch.py",
        "grade.py",
        "judge.py",
        "prepare_web_runtime.py",
        "products.py",
        "score_blind.py",
        "show-conversation.mjs",
        "test_artifact_runtime.py",
        "test_grading.py",
    ],
    "reporting": [
        "audit_trace.py",
        "frozen.py",
        "report.py",
        "scores.py",
        "test_frozen_checkout.py",
        "test_reporting.py",
    ],
}
ROOT_SCRIPTS = (
    "allocate.py",
    "dispatch_trials.py",
    "archive_evidence.py",
    "assemble_evidence.py",
    "replay_evidence.py",
    "test_archive_evidence.py",
)
INVENTORY_REGISTERED = {
    "scope.json",
    "files.jsonl",
    "claims.jsonl",
    "claim_spans.jsonl",
    "semantic_reviews.jsonl",
    "evidence-index.json",
    "evidence_annotations.jsonl",
    "deletion_candidates.jsonl",
    "mechanical_guard_candidates.jsonl",
    "consumption_annotations.jsonl",
    "ROOT_REVIEW.md",
    "integrity-check.json",
    "classifier-fix-verification.json",
    "HANDOFF.json",
    "README.md",
}
EXTRA_INVENTORY = (
    "consumer_edges.json",
    "links.json",
    "duplicates.json",
    "boundaries.json",
    "scope-additions.json",
    "claim-coverage.json",
    "claim-summary.json",
    "installed-dependency-evidence.json",
    "semantic-review-summary.json",
    "FREEZE.json",
)
TARGET_ARTIFACT = re.compile(
    r"^cccc-v[0-9]+\.[0-9]+\.[0-9]+(?:-rc[0-9]+)?(?:\+[A-Za-z0-9.-]+)?-(?:aarch64-apple-darwin|x86_64-unknown-linux-gnu|x86_64-pc-windows-msvc)\.(?:tar\.gz|zip)$"
)
CONTROL_LOGS = {
    "scope.json",
    "architecture-scope.json",
    "crate-baseline.json",
    "baseline.log",
    "candidate.log",
    "mutation.log",
    "mutation-final.log",
    "clippy.log",
    "clippy-combined.log",
    "clippy-wire.log",
    "docs-build.log",
    "docs-build-architecture.log",
    "architecture-pytest.log",
    "architecture-doc-contract.log",
    "docs-architecture-final.log",
    "architecture-tests.log",
    "crate-rejection.log",
}
T1027_LOGS = {
    "rendered-contracts.json",
    "contracts.log",
    "docs-build.log",
    "fmt.log",
    "client.log",
    "contracts-clippy.log",
    "web-lint-test.log",
    "lint-before-after.json",
    "web-check.log",
    "task-values.log",
    "validation.json",
    "socket-before.json",
    "server-envelope.log",
    "claims.json",
    "python.log",
    "python-full.log",
    "typescript-import-resolution.json",
}


def load(p):
    return json.loads(p.read_bytes())


def pretty(o):
    return (json.dumps(o, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()


def fsha(p):
    with p.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def safe_file(root, rel):
    safe_name(rel)
    path = root / rel
    for p in [path, *path.parents]:
        if p == root:
            break
        if p.is_symlink():
            raise ValueError("Evidence source is an indirect file: " + rel)
    if not path.is_file() or not path.resolve().is_relative_to(root.resolve()):
        raise ValueError("Required regular evidence file missing: " + rel)
    return path


class Members:
    def __init__(self, scanner):
        self.files = {}
        self.scanner = scanner

    def insert(self, name, source):
        name = safe_name(name, self.scanner.private_paths)
        if name in self.files:
            raise ValueError("Duplicate allowlist path: " + name)
        self.files[name] = source

    def file(self, name, base, rel):
        self.insert(name, safe_file(base, rel))

    def json(self, name, value):
        self.insert(name, pretty(value))

    def seal(self, dest, title):
        def add(t, name, raw):
            info = tarfile.TarInfo(name)
            info.size = len(raw)
            info.mode = 0o644
            info.mtime = 0
            t.addfile(info, io.BytesIO(raw))

        checks = {}
        tmp = dest.with_name("." + dest.name + ".building")
        with tmp.open("wb") as out:
            stream = (
                gzip.GzipFile(
                    filename="", fileobj=out, mode="wb", compresslevel=6, mtime=0
                )
                if dest.name.endswith(".gz")
                else out
            )
            try:
                with tarfile.open(
                    fileobj=stream, mode="w", format=tarfile.PAX_FORMAT
                ) as t:
                    for name, value in sorted(self.files.items()):
                        raw = value.read_bytes() if isinstance(value, Path) else value
                        self.scanner.examine(name, raw)
                        add(t, name, raw)
                        checks[name] = digest(raw)
                    metadata = pretty(
                        {
                            "package": title,
                            "version": 1,
                            "files_before_receipt": len(checks),
                            "private_notes": "Original private note bodies are excluded; the inventory retains metadata-only rows.",
                            "inclusion": "Explicit path and artifact allowlists; no working trees, dependencies, target directories or credentials.",
                            "scanner_counts": dict(self.scanner.stats),
                        }
                    )
                    add(t, "BUNDLE.json", metadata)
                    checks["BUNDLE.json"] = digest(metadata)
                    manifest = "".join(
                        sha + "  " + name + "\n" for name, sha in sorted(checks.items())
                    ).encode()
                    add(t, "MANIFEST.sha256", manifest)
            finally:
                if stream is not out:
                    stream.close()
        verification = verify_package(tmp)
        if dest.exists() and fsha(dest) != verification["sha256"]:
            raise FileExistsError(
                "Existing package differs; use a separate output directory: "
                + str(dest)
            )
        tmp.replace(dest)
        verification["file"] = dest.name
        return verification


def proved_artifacts(members, prefix, base, kind):
    root = base
    members.file(prefix + "summary.json", root, "summary.json")
    if kind == "membership":
        for name in ("task-conversation.mjs", "membership-observations.json"):
            if (root / name).is_file():
                members.file(prefix + name, root, name)
        permitted = {
            "summary.json",
            "task-conversation.mjs",
            "membership-observations.json",
        }
        if any(f.is_file() and f.name not in permitted for f in root.iterdir()):
            raise ValueError("Unexpected membership objective artifact")
    elif (root / "archives").is_dir():
        for f in sorted((root / "archives").iterdir()):
            if not TARGET_ARTIFACT.fullmatch(f.name):
                raise ValueError("Unexpected objective build artifact")
            members.file(prefix + "archives/" + f.name, root, "archives/" + f.name)


def add_grades(members, prefix, root, rows):
    packets = load(root / "packets-sealed.json")["packets"]
    judgments = load(root / "judgments-sealed.json")["decisions"]
    ids = {r["id"] for r in rows}
    if set(packets) != ids or set(judgments) != ids:
        raise ValueError("Incomplete judge seals")
    for name in ("packets-sealed.json", "judgments-sealed.json", "judge-order.json"):
        members.file(prefix + name, root, name)
    for row in rows:
        key = row["id"]
        slug = row["task"]
        room = root / key
        dest = prefix + key + "/"
        members.file(dest + "blind/submission.json", room, "blind/submission.json")
        if fsha(room / "blind/submission.json") != packets[key]:
            raise ValueError("Blind packet seal mismatch")
        for n in JUDGE:
            members.file(dest + "judgment/" + n, room, "judgment/" + n)
            if fsha(room / "judgment" / n) != judgments[key][n]:
                raise ValueError("Judge envelope seal mismatch")
        if set(judgments[key]) != set(JUDGE):
            raise ValueError("Unregistered judgment evidence type")
        proved_artifacts(members, dest + "objective/", room / "objective", slug)
        if slug == "membership":
            n = "product/task-conversation.mjs"
            if (room / n).is_file():
                members.file(dest + n, room, n)
        else:
            for f in sorted((room / "product/dist").iterdir()):
                if not TARGET_ARTIFACT.fullmatch(f.name):
                    raise ValueError("Unexpected demonstration package")
                n = "product/dist/" + f.name
                members.file(dest + n, room, n)


def score(members, prefix, root, rows):
    for name in SCORE:
        members.file(prefix + name, root, name)
    for row in rows:
        name = "traces/" + row["id"] + ".json"
        members.file(prefix + name, root, name)


def attach_inventory(parent, scanner, study, inv):
    m = Members(scanner)
    formal = study / "work/audits/agent-context/inventory/results"
    for n in ("files.csv", "claims.jsonl.gz", "coverage.json"):
        m.file("inventory/final/" + n, formal, n)
    m.file("inventory/machine/ARTIFACTS.json", inv, "ARTIFACTS.json")
    certified = load(inv / "ARTIFACTS.json")
    if {c["path"] for c in certified} != INVENTORY_REGISTERED:
        raise ValueError("Unexpected inventory certification roster")
    for entry in certified:
        name = entry["path"]
        p = safe_file(inv, name)
        if fsha(p) != entry["sha256"] or p.stat().st_size != entry["bytes"]:
            raise ValueError("Original inventory digest mismatch: " + name)
        m.file("inventory/machine/" + name, inv, name)
    for name in EXTRA_INVENTORY:
        m.file("inventory/machine/" + name, inv, name)
    coverage = load(formal / "coverage.json")
    # The raw source claims contain prose; check the content exclusions before adding the packages.
    for f in (inv / "claims.jsonl", inv / "semantic_reviews.jsonl"):
        with f.open() as stream:
            for line in stream:
                r = json.loads(line)
                if r.get("path") in scanner.private_paths:
                    raise ValueError("Private note was bound as inventory prose")
    with gzip.open(formal / "claims.jsonl.gz", "rt") as stream:
        count = 0
        for line in stream:
            r = json.loads(line)
            count += 1
            if r["path"] in scanner.private_paths:
                raise ValueError("Private note appears in final claims")
    if count != coverage["source_units"]:
        raise ValueError("Final inventory count disagrees")
    with (formal / "files.csv").open() as f:
        files = list(csv.DictReader(f))
    if len(files) != coverage["files"]:
        raise ValueError("Final inventory file count disagrees")
    m.json(
        "inventory/provenance.json",
        {
            "official": "inventory/final",
            "file_count": len(files),
            "source_units": count,
            "initial_classification": "inventory/machine/claims.jsonl",
            "initial_candidates_are_not_final_decisions": True,
            "private_note_metadata_only_count": len(scanner.private_paths),
            "semantic_sources_in_sibling_package": SEMANTICS,
            "private_note_plaintext_claim_rows": 0,
        },
    )
    return m.seal(
        parent / INVENTORY, "Agent-facing file inventory and typed/consumer evidence"
    )


def inner_manifest(path):
    out = {}
    seen = set()
    with tarfile.open(path, "r:*") as t:
        for member in t:
            n = safe_name(member.name)
            if n in seen:
                raise ValueError("Duplicate semantic evidence member")
            seen.add(n)
            if member.isdir():
                continue
            if not member.isreg():
                raise ValueError("Indirect semantic evidence member")
            out[n] = hashlib.file_digest(t.extractfile(member), "sha256").hexdigest()
    return "".join(sha + "  " + n + "\n" for n, sha in sorted(out.items())).encode()


def attach_semantics(parent, scanner, study):
    root = study / "claim-review/delivery"
    m = Members(scanner)
    meta = load(root / "manifest.json")
    m.file("semantic/original-manifest.json", root, "manifest.json")
    names = {"semantic-review-merge.tar.gz", "semantic-review-raw-evidence.tar.gz"}
    if {p["file"] for p in meta["bundles"]} != names:
        raise ValueError("Unexpected semantic archive")
    for rec in meta["bundles"]:
        n = rec["file"]
        p = safe_file(root, n)
        if fsha(p) != rec["sha256"] or p.stat().st_size != rec["bytes"]:
            raise ValueError("Semantic delivery seal differs")
        m.file("semantic/" + n, root, n)
        m.insert("semantic/" + n + ".members.sha256", inner_manifest(p))
    return m.seal(
        parent / SEMANTICS,
        "Independent semantic review and its original model receipts",
    )


def run_package(parent, scanner, study, inv_cert, semantic_cert):
    m = Members(scanner)
    raw = study / "raw"
    lab = study / "lab"
    audit = study / "work/audits/agent-context"
    e = audit / "eval"
    rows = load(raw / "allocation.json")
    assert len(rows) == 18 and len({r["id"] for r in rows}) == 18
    prereg = load(audit / "prereg-seal.json")
    for name, expected in prereg["registered_files"].items():
        if fsha(safe_file(audit, name)) != expected:
            raise ValueError("Registered artifact differs: " + name)
    if (
        fsha(raw / "allocation.json") != prereg["allocation_sha256"]
        or fsha(lab / "manifest.json") != prereg["condition_manifest_sha256"]
    ):
        raise ValueError("Frozen experiment mismatch")
    for n in ("PREREGISTRATION.md", "prereg-seal.json", "REPRODUCE.md"):
        m.file("audit/" + n, audit, n)
    for n in ROOT_SCRIPTS:
        m.file("audit/eval/" + n, e, n)
    for area, items in AREAS.items():
        for name in items:
            m.file("audit/eval/" + area + "/" + name, e, area + "/" + name)
    for slug in ("membership", "archive"):
        for side in ("parent", "reference"):
            rel = "cases/calibration/" + slug + "/" + side + "/"
            proved_artifacts(m, "audit/eval/" + rel, e / rel, slug)
    for name in (
        "manifest.json",
        "document-corpus.json",
        "local-inputs.json",
        "local-inputs.tar.gz",
    ):
        m.file("lab/" + name, lab, name)
    for task in ("membership", "archive"):
        for arm in "ABC":
            for area in ("contexts", "available"):
                rel = f"{area}/{task}/{arm}.json"
                m.file("lab/" + rel, lab, rel)
    for n in (
        "allocation.json",
        "anonymous-roster.json",
        "transport-opus.json",
        "transport-sonnet.json",
        "grading-runtime-repair.json",
        "registered-web-deps/package.json",
        "registered-web-deps/package-lock.json",
        "regression-green.log",
        "regression-red.log",
    ):
        m.file("raw/" + n, raw, n)
    sealed_roster = {row["id"]: row["task"] for row in rows}
    if {
        r["id"]: r["task"] for r in load(raw / "anonymous-roster.json")
    } != sealed_roster:
        raise ValueError("Anonymous roster does not cover allocation")
    witnesses = {}
    for r in rows:
        key = r["id"]
        room = raw / "trials" / key
        for n in (
            "request.txt",
            "execution.json",
            "driver.log",
            "trace/trace.jsonl",
            "trace/summary.json",
        ):
            m.file(f"raw/trials/{key}/" + n, room, n)
        trace = load(room / "trace/summary.json")
        seen = (
            set(trace["opened"]) | set(trace["content_matched"]) | set(trace["listed"])
        )
        if scanner.private_paths.intersection(seen):
            raise ValueError("Private note appeared in a solver trace")
        files = {}
        for path in trace["changed_files"]:
            f = safe_file(room / "checkout", path)
            files[path] = {"sha256": fsha(f), "bytes": f.stat().st_size}
        witnesses[key] = {"head": trace["head"], "files": files}
    m.json("raw/checkout-witnesses.json", witnesses)
    add_grades(m, "raw/grades-with-lock/", raw / "grades-with-lock", rows)
    add_grades(m, "method/grades-original/", raw / "grades", rows)
    score(m, "raw/scorecard-final/", raw / "scorecard-final", rows)
    score(m, "method/scorecard-initial/", raw / "scorecard", rows)
    score(m, "method/scorecard-crlf-repaired/", raw / "scorecard-v2", rows)
    m.file("method/verification-events.json", audit, "results/verification-events.json")
    # As-built checks for the 9338e675d audit changes. Exclude control source trees and build products.
    con = study / "contract-evidence"
    for f in sorted(CONTROL_LOGS):
        if (con / f).is_file():
            m.file("migration-controls/" + f, con, f)
    for f in sorted(T1027_LOGS):
        if (con / "t1027" / f).is_file():
            m.file("migration-controls/t1027/" + f, con, "t1027/" + f)
    truth = load(raw / "scorecard-final/scorecard.json")
    medians = [
        {"task": x["task"], "arm": x["arm"], "median": x["median"], "n": x["n"]}
        for x in truth["medians"]
    ]
    if sum(bool(r["valid"]) for r in truth["trials"]) != 18:
        raise ValueError("Official result set is incomplete")
    lock = load(raw / "registered-web-deps/package-lock.json")["packages"]
    versions = {}
    for name, cmd in (
        ("python", [sys.executable, "--version"]),
        ("node", ["node", "--version"]),
        ("npm", ["npm", "--version"]),
        ("git", ["git", "--version"]),
        ("claude_cli", ["claude", "--version"]),
    ):
        versions[name] = subprocess.check_output(cmd, text=True).strip()
    m.json(
        "VERSIONS.json",
        {
            "source_baseline": prereg["baseline"],
            "solver_model_requested_and_observed": truth["solver"],
            "judge_model_requested_and_observed": truth["judge"],
            "solver_instances": len(rows),
            "official_judge_instances": 18,
            "original_judge_instances_retained_in_appendix": 18,
            "package_time_environment": versions,
            "runtime_lock": {
                "rolldown": lock["node_modules/rolldown"]["version"],
                "i18next": lock["node_modules/i18next"]["version"],
                "sha256": fsha(raw / "registered-web-deps/package-lock.json"),
            },
            "artifact_runtime_method": "Original signed solver traces; all 18 artifacts rebuilt with their historical npm lock and independently graded again. Only grades-with-lock is official.",
        },
    )
    m.json(
        "METHOD.json",
        {
            "official_scorecard": "raw/scorecard-final/scorecard.json",
            "official_scorecard_sha256": fsha(raw / "scorecard-final/scorecard.json"),
            "official_grades": "raw/grades-with-lock",
            "initial_grades": "method/grades-original",
            "crlf_replay": "method/scorecard-crlf-repaired",
            "initial_score": "method/scorecard-initial",
            "repaired_packet_count": load(audit / "results/verification-events.json")[
                "changed_anonymous_packet_count"
            ],
            "valid_runs": 18,
            "medians": medians,
            "winners": {k: v["selected"] for k, v in truth["selection"].items()},
            "sibling_packages": [inv_cert, semantic_cert],
            "limitations": [
                "Two registered tasks, three replicates per arm, controlled file tools and two fixed models.",
                "A-B-C tests repository context sets, not isolated causal effects of each file.",
                "The grader replay uses saved model answers; fresh inference is stochastic. Per-tool wall times were not observed.",
            ],
        },
    )
    return m.seal(
        parent / RUN,
        "Blinded context study, official regrade, raw trials and method appendix",
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--study", required=True, type=Path)
    ap.add_argument("--inventory", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    a = ap.parse_args()
    study = a.study.resolve(strict=True)
    inv = a.inventory.resolve(strict=True)
    dest = a.out.resolve()
    dest.mkdir(parents=True, exist_ok=True)
    private = load(inv / "private-note-metadata.json")
    if any(
        r.get("claim_domain") is not False or r.get("sha256") is not None
        for r in private
    ):
        raise ValueError(
            "Private-note metadata unexpectedly contains a content claim or digest"
        )
    names = {r["path"] for r in private}
    inventory = attach_inventory(dest, Scanner(names), study, inv)
    semantic = attach_semantics(dest, Scanner(names), study)
    core = run_package(dest, Scanner(names), study, inventory, semantic)
    certificates = [core, inventory, semantic]
    index = {"version": 1, "official_package": RUN, "packages": certificates}
    (dest / "evidence-index.json").write_bytes(pretty(index))
    (dest / "EVIDENCE.sha256").write_text(
        "".join(c["sha256"] + "  " + c["file"] + "\n" for c in certificates)
        + fsha(dest / "evidence-index.json")
        + "  evidence-index.json\n"
    )
    print(json.dumps(index, ensure_ascii=False))


if __name__ == "__main__":
    main()
