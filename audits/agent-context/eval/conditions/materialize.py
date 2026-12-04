"""Build and check clean isolated snapshots for the agent-context experiment."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from corpus import Blob, MINIMAL, PARENTS, TEXT_BASE, context_for, freeze_local, frozen_local, local_inputs, treatment_text, variants


def git(directory, *args, input_bytes=None):
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(
        GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0",
        GIT_AUTHOR_NAME="Study", GIT_COMMITTER_NAME="Study",
        GIT_AUTHOR_EMAIL="study@example.invalid", GIT_COMMITTER_EMAIL="study@example.invalid",
        GIT_AUTHOR_DATE="2026-01-01T00:00:00+0000", GIT_COMMITTER_DATE="2026-01-01T00:00:00+0000",
    )
    return subprocess.run(
        ["git", "-C", str(directory), *args], input=input_bytes, env=env,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True,
    ).stdout


def git_tree(directory, ref):
    entries = {}
    for item in git(directory, "ls-tree", "-rz", "--full-tree", ref).split(b"\0"):
        if not item:
            continue
        info, path = item.split(b"\t", 1)
        mode, kind, oid = info.decode().split(" ")
        if kind != "blob" or mode not in {"100644", "100755"}:
            raise ValueError(f"unexpected indirect file or submodule in historical checkout: {path!r}")
        entries[path.decode()] = (mode, oid)
    return entries


def text_files(repo, local):
    result = {name: Blob(git(repo, "cat-file", "blob", oid), mode, "versioned")
              for name, (mode, oid) in git_tree(repo, TEXT_BASE).items() if treatment_text(name)}
    for path, blob in local.items():
        if treatment_text(path):
            if path in result and result[path].content != blob.content:
                raise ValueError(f"local/committed input collision at {path}")
            result[path] = blob
    return result


def tree_signature(entries):
    raw = b"".join(f"{mode}\t{oid}\t{path}\0".encode() for path, (mode, oid) in sorted(entries.items()))
    return hashlib.sha256(raw).hexdigest()


def blob_oid(blob):
    return hashlib.sha1(f"blob {len(blob.content)}\0".encode() + blob.content).hexdigest()


def save_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as output:
        json.dump(data, output, ensure_ascii=False, indent=2, sort_keys=True)
        output.write("\n")
    os.replace(output.name, path)


def make_template(repo, templates, task, arm, historical, extra_code, documents):
    templates.mkdir(parents=True, exist_ok=True)
    final = templates / f"{task}-{arm}.git"
    common = dict(historical)
    added = {**extra_code, **documents}
    expected = {**common, **{path: (blob.mode, blob_oid(blob)) for path, blob in added.items()}}
    with tempfile.TemporaryDirectory(dir=templates) as tmp:
        destination = Path(tmp) / "objects.git"
        git(tmp, "init", "-q", "--bare", "--template=", "--initial-branch=work", str(destination))
        alternate = destination / "objects/info/alternates"
        source_git = Path(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").decode().strip())
        alternate.write_text(str(source_git / "objects") + "\n")
        # Only newly added blob bytes are written; all historical code comes
        # straight from immutable object IDs, never the live working tree.
        for blob in added.values():
            if blob.origin != "versioned":
                git(destination, "hash-object", "-w", "--stdin", input_bytes=blob.content)
        records = b"".join(f"{mode} {oid}\t{name}\0".encode() for name, (mode, oid) in sorted(expected.items()))
        git(destination, "update-index", "-z", "--index-info", input_bytes=records)
        tree = git(destination, "write-tree").decode().strip()
        rev = git(destination, "commit-tree", tree, input_bytes=b"Checkout\n").decode().strip()
        git(destination, "update-ref", "refs/heads/work", rev)
        git(destination, "-c", "pack.threads=1", "repack", "-a", "-q", "-d")
        alternate.unlink()
        if git_tree(destination, rev) != expected:
            raise ValueError("materialized Git tree did not match expected input")
        if git(destination, "rev-list", "--count", "--all").strip() != b"1":
            raise ValueError("template contains other commits")
        if git(destination, "fsck", "--full", "--no-reflogs", "--unreachable").strip():
            raise ValueError("template contains unreachable Git objects")
        if final.exists():
            if git(final, "rev-parse", "HEAD").decode().strip() != rev:
                raise ValueError(f"refusing to change a frozen template: {final}")
        else:
            destination.rename(final)
    return rev, tree, expected


def prepare(args):
    repo, lab = args.repo.resolve(), args.lab.resolve()
    lab.mkdir(parents=True, exist_ok=True)
    archive = lab / "local-inputs.tar.gz"
    if args.local_snapshot:
        if archive.exists() and archive.read_bytes() != args.local_snapshot.read_bytes():
            raise ValueError("supplied local snapshot differs from the frozen lab inputs")
        if not archive.exists():
            shutil.copyfile(args.local_snapshot, archive)
    if not archive.exists():
        freeze_local(archive, local_inputs(repo))
    local = frozen_local(archive)
    full = text_files(repo, local)
    extra_code = {path: blob for path, blob in local.items() if not treatment_text(path)}
    save_json(lab / "local-inputs.json", {
        path: {"bytes": len(blob.content), "sha256": blob.sha256, "mode": blob.mode,
               "treatment": treatment_text(path)}
        for path, blob in sorted(local.items())
    })
    full_manifest = {p: {"bytes": len(b.content), "sha256": b.sha256, "origin": b.origin, "mode": b.mode}
                     for p, b in sorted(full.items())}
    save_json(lab / "document-corpus.json", full_manifest)
    report = {"text_revision": TEXT_BASE, "local_input_archive_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
              "common_local_files": sorted(extra_code), "tasks": {}}
    for task, parent in PARENTS.items():
        historical = {path: entry for path, entry in git_tree(repo, parent).items() if not treatment_text(path)}
        if extra_code.keys() & historical.keys():
            raise ValueError("local skill programs overlap historical application code")
        arms, mappings = variants(task, full)
        row = {"historical_parent": parent, "domain_source_lines": mappings, "conditions": {}}
        report["tasks"][task] = row
        signature = None
        for arm, documents in arms.items():
            commit, tree, entries = make_template(repo, lab / "templates", task, arm, historical, extra_code, documents)
            common = {path: entry for path, entry in entries.items() if not treatment_text(path)}
            new_signature = tree_signature(common)
            if signature and signature != new_signature:
                raise ValueError(f"non-treatment tree changed in {task}/{arm}")
            signature = new_signature
            context = context_for(task, arm, documents)
            save_json(lab / "contexts" / task / (arm + ".json"), context)
            inventory = {p: {"bytes": len(b.content), "sha256": b.sha256, "origin": b.origin} for p, b in sorted(documents.items())}
            save_json(lab / "available" / task / (arm + ".json"), inventory)
            index = context["text"].encode()
            row["conditions"][arm] = {
                "commit": commit, "tree": tree, "documents": len(documents),
                "available_bytes": sum(len(b.content) for b in documents.values()),
                "document_tree_sha256": tree_signature({p: entries[p] for p in documents}),
                "injected_bytes": len(index), "injected_text_sha256": hashlib.sha256(index).hexdigest(),
                "registered_skills": sum(p.endswith("/SKILL.md") for p in documents),
                "common_paths": len(common), "common_tree_sha256": signature,
            }
            print(f"{task} {arm}  {commit}  {len(documents)} files  {len(index)} injected bytes", flush=True)
        if len(arms["C"]) != 1 or arms["C"]["AGENTS.md"].content != MINIMAL:
            raise ValueError("unexpected minimal condition")
    save_json(lab / "manifest.json", report)


def checkout(args):
    lab, destination = args.lab.resolve(), args.dest.resolve()
    if destination.exists():
        raise FileExistsError(f"replicate needs a new path: {destination}")
    manifest = json.loads((lab / "manifest.json").read_text())
    rev = manifest["tasks"][args.task]["conditions"][args.condition]["commit"]
    template = lab / "templates" / f"{args.task}-{args.condition}.git"
    destination.parent.mkdir(parents=True, exist_ok=True)
    git(destination.parent, "init", "-q", "--template=", "--initial-branch=work", str(destination))
    git(destination, "config", "core.logAllRefUpdates", "false")
    # A file transport, not shared-clone hard links or object alternates.
    git(destination, "fetch", "-q", "--no-tags", "--no-write-fetch-head", template.as_uri(), "refs/heads/work:refs/heads/transfer")
    git(destination, "checkout", "-q", "--detach", rev)
    git(destination, "update-ref", "-d", "refs/heads/transfer")
    if git(destination, "remote").strip() or git(destination, "for-each-ref").strip():
        raise ValueError("remote or named ref retained in replicate")
    if git(destination, "rev-list", "HEAD").decode().splitlines() != [rev]:
        raise ValueError("replicate is not a root commit")
    if git(destination, "status", "--porcelain=v1", "--untracked-files=all").strip():
        raise ValueError("replicate did not start clean")
    if (destination / ".git/objects/info/alternates").exists():
        raise ValueError("replicate has an external object reference")
    print(rev)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    make = sub.add_parser("prepare")
    make.add_argument("--repo", type=Path, required=True)
    make.add_argument("--lab", type=Path, required=True)
    make.add_argument("--local-snapshot", type=Path)
    clone = sub.add_parser("checkout")
    clone.add_argument("--lab", type=Path, required=True)
    clone.add_argument("--task", choices=PARENTS, required=True)
    clone.add_argument("--condition", choices=("A", "B", "C"), required=True)
    clone.add_argument("--dest", type=Path, required=True)
    args = parser.parse_args()
    (prepare if args.action == "prepare" else checkout)(args)


if __name__ == "__main__":
    main()
