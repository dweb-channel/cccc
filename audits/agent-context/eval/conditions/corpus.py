"""Select the versioned text and frozen repository-local skill inputs."""

from __future__ import annotations

import gzip
import hashlib
import io
import json
import os
import stat
import tarfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath


TEXT_BASE = "9338e675d862b9ecd8a05f67ed9024533387b5ba"
PARENTS = {
    "membership": "ee55d95a49c2f517ec565686d816b9619fb95448",
    "archive": "d539b3243034f9b794b13de6d4ce350788da3bfd",
}
MINIMAL = "按已有接口和调用者使用的行为完成任务。\n".encode()
SOURCES = {
    "membership": {"docs/standards/CCCC_DAEMON_IPC_V1.md": [(6187, 6251)]},
    "archive": {
        "docs/rust-migration.md": [(113, 119), (132, 142)],
        "docs/guide/quality-gates.md": [(72, 76), (137, 146)],
    },
}
SKILL_ROOTS = (".agents/skills", ".codex/skills", ".claude/skills", ".ts-agent/skills")
RULE_ROOTS = (".cursor/rules", ".github/instructions", ".claude/rules")
LOCAL_DOCUMENT_ROOTS = ("docs/superpowers", "docs/plan", "docs/review")
ROOT_FILES = ("AGENTS.md", "AGENTS.override.md", "CLAUDE.md", "GEMINI.md", ".cursorrules", ".clinerules")
DOC_SUFFIXES = {".md", ".mdx", ".rst", ".adoc", ".asciidoc", ".mdc", ".rules"}


@dataclass(frozen=True)
class Blob:
    content: bytes
    mode: str
    origin: str

    @property
    def sha256(self):
        return hashlib.sha256(self.content).hexdigest()


def in_directory(path, directory):
    return path.startswith(directory + "/")


def treatment_text(path):
    p = PurePosixPath(path)
    if p.suffix.lower() in DOC_SUFFIXES or p.name in ROOT_FILES:
        return True
    if any(in_directory(path, directory) for directory in RULE_ROOTS):
        return True
    if any(in_directory(path, directory) for directory in SKILL_ROOTS):
        # The CSV files are guidance lookup tables. The skill's default prompt
        # lives in its agent-facing interface metadata. Tests and scripts stay common.
        return p.suffix.lower() == ".csv" or path.endswith("/agents/openai.yaml")
    return False


def local_input_allowed(name):
    path = PurePosixPath(name)
    if path.is_absolute() or any(part in {"..", ".git", ".shared", "__pycache__", "node_modules"} or part.startswith(".env") for part in path.parts):
        return False
    if name in ROOT_FILES:
        return True
    if any(in_directory(name, root) for root in LOCAL_DOCUMENT_ROOTS):
        return path.suffix.lower() in DOC_SUFFIXES
    return any(in_directory(name, root) for root in (*SKILL_ROOTS, *RULE_ROOTS)) and path.suffix.lower() in (
        DOC_SUFFIXES | {".csv", ".py", ".sh", ".json", ".yaml", ".yml"}
    )


def local_inputs(repo):
    repo = repo.resolve()

    def read_file(path):
        relative = path.relative_to(repo).as_posix()
        if any(parent.is_symlink() for parent in [path, *path.parents] if parent.is_relative_to(repo)):
            raise ValueError(f"unexpected symlink: {relative}")
        if path.resolve().relative_to(repo) != Path(relative):
            raise ValueError(f"indirect skill path: {relative}")
        mode = "100755" if path.stat().st_mode & stat.S_IXUSR else "100644"
        return relative, Blob(path.read_bytes(), mode, "working-directory")

    found = {}
    for name in ROOT_FILES:
        p = repo / name
        if not p.is_symlink() and p.is_file():
            key, blob = read_file(p)
            found[key] = blob
    for directory in (*SKILL_ROOTS, *RULE_ROOTS, *LOCAL_DOCUMENT_ROOTS):
        start = repo / directory
        if any(p.is_symlink() for p in [start, *start.parents] if p.is_relative_to(repo)):
            continue
        if not start.is_dir():
            continue
        for root, dirs, files in os.walk(start, followlinks=False):
            home = Path(root)
            dirs[:] = sorted(d for d in dirs if d not in {".git", "__pycache__", "node_modules"} and not (home / d).is_symlink())
            for name in sorted(files):
                p = home / name
                if p.is_symlink() or not p.is_file():
                    continue
                # Only known source/document types are copied from registered roots.
                if not local_input_allowed(p.relative_to(repo).as_posix()):
                    continue
                key, blob = read_file(p)
                found[key] = blob
    return found


def freeze_local(path, inputs):
    if path.exists():
        raise FileExistsError(path)
    with path.open("xb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as compressed, tarfile.open(fileobj=compressed, mode="w") as archive:
        for name, blob in sorted(inputs.items()):
            info = tarfile.TarInfo(name)
            info.size = len(blob.content)
            info.mode = int(blob.mode, 8) & 0o777
            info.mtime = 0
            archive.addfile(info, io.BytesIO(blob.content))


def frozen_local(path):
    result = {}
    with tarfile.open(path, "r:gz") as archive:
        for entry in archive:
            name = entry.name
            parts = PurePosixPath(name).parts
            if not entry.isfile() or not parts or ".." in parts or name.startswith("/") or name in result:
                raise ValueError(f"invalid frozen record: {name}")
            if not local_input_allowed(name):
                raise ValueError(f"unregistered input: {name}")
            result[name] = Blob(archive.extractfile(entry).read(), "100755" if entry.mode & 0o100 else "100644", "working-directory")
    return result


def variants(task, full):
    root = Blob(MINIMAL, "100644", "minimum")
    domain = {"AGENTS.md": root}
    mappings = {}
    for path, ranges in SOURCES[task].items():
        lines = full[path].content.splitlines(keepends=True)
        excerpt = bytearray()
        mappings[path] = []
        for start, end in ranges:
            if not 0 < start <= end <= len(lines):
                raise ValueError(f"invalid source range for {path}")
            if excerpt:
                excerpt += b"\n"
            first = excerpt.count(b"\n") + 1
            excerpt += b"".join(lines[start - 1:end])
            mappings[path].append({"start": start, "end": end, "excerpt_start": first, "excerpt_end": first + end - start})
        domain[path] = Blob(bytes(excerpt), full[path].mode, "domain-excerpt")
    return {"A": full, "B": domain, "C": {"AGENTS.md": root}}, mappings


def strings_at_front(path, blob):
    lines = blob.content.decode("utf-8").splitlines()
    if not lines or lines[0].strip() != "---":
        raise ValueError(f"no skill front matter: {path}")
    metadata = {}
    for number, line in enumerate(lines[1:], 2):
        if line.strip() == "---":
            break
        for key in ("name", "description"):
            if line.startswith(key + ":"):
                value = line[len(key) + 1:].strip()
                if value.startswith('"'):
                    value = json.loads(value)
                if not value or value in {"|", ">", "|-", ">-"}:
                    raise ValueError(f"unexpected multiline {key} in {path}")
                metadata[key] = (number, value)
    if metadata.keys() != {"name", "description"}:
        raise ValueError(f"incomplete skill: {path}")
    return metadata


def context_for(task, arm, docs):
    sections, injected, listed = [], [], []
    root_paths = ["AGENTS.md"]
    if arm == "A" and task == "membership":
        root_paths.append("web/AGENTS.md")
    for path in root_paths:
        content = docs[path].content.decode("utf-8")
        sections.append(content.rstrip("\n"))
        injected.append({"path": path, "start_line": 1, "end_line": len(content.splitlines()), "scope": "full"})
    if arm == "A":
        entries = []
        for path, blob in sorted(docs.items()):
            if PurePosixPath(path).name != "SKILL.md":
                continue
            meta = strings_at_front(path, blob)
            name_at, name = meta["name"]
            desc_at, desc = meta["description"]
            entries.append(f"- {name} ({path}): {desc}")
            listed.append(path)
            for line_number in (name_at, desc_at):
                injected.append({"path": path, "start_line": line_number, "end_line": line_number, "scope": "metadata"})
        sections.append("可按需打开的仓库技能\n" + "\n".join(entries))
    if arm == "B":
        listed.extend(sorted(SOURCES[task]))
        sections.append("可按需打开的领域参考\n" + "\n".join(f"- {path}" for path in listed))
    return {"text": "\n\n".join(sections) + "\n", "injected": injected, "listed": listed}
