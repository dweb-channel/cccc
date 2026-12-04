"""Repository-relative operations available to one trial."""

from __future__ import annotations

import fnmatch
import hashlib
import os
import stat
import subprocess
import tempfile
from pathlib import Path, PurePosixPath

MAX_FILE = 5_000_000
MAX_OUTPUT = 18_000
MAX_WRITE = 180_000
MAX_LINE_COUNT = 240
MAX_RESULTS = 60


class RequestError(ValueError):
    """Public, path-independent operation failure."""


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def path_name(value: object) -> str:
    if not isinstance(value, str) or not value or len(value) > 512:
        raise RequestError("Expected a relative file path")
    if value.startswith(("/", "~")) or "\\" in value or any(ord(c) < 32 for c in value):
        raise RequestError("Path is unavailable")
    parts = value.split("/")
    forbidden = {
        ".git",
        ".ssh",
        ".aws",
        ".gnupg",
        ".shared",
        ".venv",
        "node_modules",
        "__pycache__",
    }
    if [part.casefold() for part in parts[:2]] == ["audits", "agent-context"]:
        raise RequestError("Path is unavailable")
    if any(p in {"", ".", ".."} or p.casefold() in forbidden for p in parts):
        raise RequestError("Path is unavailable")
    name = parts[-1].casefold()
    if (
        name == ".env"
        or name.startswith(".env.")
        or name
        in {
            ".npmrc",
            ".netrc",
            "auth.json",
            "credentials",
            "credentials.json",
            "settings.local.json",
            "id_rsa",
            "id_ed25519",
        }
        or name.endswith((".pem", ".key", ".p12", ".pfx"))
    ):
        raise RequestError("Path is unavailable")
    return value


def integer(value, minimum, maximum):
    if type(value) is not int or not minimum <= value <= maximum:
        raise RequestError(f"Expected an integer between {minimum} and {maximum}")
    return value


def pattern(value):
    if not isinstance(value, str) or not value or len(value) > 256 or "\\" in value:
        raise RequestError("Invalid relative glob")
    if value.startswith(("/", "~")) or any(
        p in {"..", ".git"} for p in value.casefold().split("/")
    ):
        raise RequestError("Invalid relative glob")
    return value


def write_spec(value):
    if isinstance(value, list):
        value = {"paths": value}
    if not isinstance(value, dict) or set(value) - {"paths", "globs"}:
        raise ValueError("allowed-writes must contain paths and/or globs")
    paths, globs = value.get("paths", []), value.get("globs", [])
    if (
        not isinstance(paths, list)
        or not isinstance(globs, list)
        or not (paths or globs)
    ):
        raise ValueError("allowed-writes must authorize at least one path or glob")
    return {
        "paths": sorted({path_name(p) for p in paths}),
        "globs": sorted({pattern(p) for p in globs}),
    }


class Workspace:
    def __init__(self, root, allowed):
        self.root = Path(root).resolve(strict=True)
        self.allowed = write_spec(allowed)

        # Disable user fsmonitor and external diff drivers in host bookkeeping.
        def git(*args):
            result = subprocess.run(
                ["git", "-c", "core.fsmonitor=false", *args],
                cwd=self.root,
                capture_output=True,
                check=False,
            )
            if result.returncode:
                raise ValueError("Cannot verify the trial's Git checkout")
            return result.stdout

        if (
            Path(os.fsdecode(git("rev-parse", "--show-toplevel")).strip()).resolve()
            != self.root
        ):
            raise ValueError("checkout must be the Git working tree root")
        if git("status", "--porcelain=v1", "-z", "--untracked-files=all"):
            raise ValueError("A trial must begin on a clean commit")
        self.head = git("rev-parse", "HEAD").decode().strip()
        self.names = set()
        for entry in git("ls-files", "--stage", "-z").split(b"\0"):
            if not entry:
                continue
            metadata, raw = entry.split(b"\t", 1)
            if metadata.split()[0] not in (b"100644", b"100755"):
                continue
            try:
                rel = path_name(raw.decode("utf-8"))
            except (RequestError, UnicodeError):
                continue
            self.names.add(rel)
        self.original = {}
        self.text_cache = {}

    def actual(self, rel, creating=False):
        rel = path_name(rel)
        current = self.root
        parts = PurePosixPath(rel).parts
        for index, part in enumerate(parts):
            current = current / part
            try:
                mode = current.lstat().st_mode
            except FileNotFoundError:
                if creating:
                    continue
                raise RequestError("File is unavailable") from None
            if stat.S_ISLNK(mode):
                raise RequestError("Links are unavailable")
            final = index == len(parts) - 1
            if (not final and not stat.S_ISDIR(mode)) or (
                final and not stat.S_ISREG(mode)
            ):
                raise RequestError("Expected a regular file")
        return current

    def get(self, rel):
        rel = path_name(rel)
        if rel not in self.names:
            raise RequestError("File is unavailable")
        if rel not in self.text_cache:
            target = self.actual(rel)
            if target.stat().st_size > MAX_FILE:
                raise RequestError("File exceeds the text reader limit")
            data = target.read_bytes()
            if b"\0" in data:
                raise RequestError("Binary file")
            try:
                contents = data.decode("utf-8")
            except UnicodeError:
                raise RequestError("Non-UTF-8 file") from None
            self.text_cache[rel] = contents
        return self.text_cache[rel]

    def glob_names(self, glob):
        return sorted(name for name in self.names if fnmatch.fnmatchcase(name, glob))

    def page(self, action):
        return (
            integer(action.get("offset", 0), 0, 1_000_000),
            integer(action.get("limit", 32), 1, MAX_RESULTS),
        )

    def list(self, action):
        names = self.glob_names(pattern(action.get("glob", "*")))
        offset, limit = self.page(action)
        shown = names[offset : offset + limit]
        return {
            "paths": shown,
            "total": len(names),
            "more": offset + len(shown) < len(names),
        }

    def search(self, action):
        needle = action.get("text")
        if not isinstance(needle, str) or not 1 <= len(needle) <= 250 or "\n" in needle:
            raise RequestError("Search needs one literal string of 1–250 characters")
        offset, limit = self.page(action)
        matches = []
        skipped = 0
        for rel in self.glob_names(pattern(action.get("glob", "*"))):
            try:
                contents = self.get(rel)
            except RequestError:
                continue
            for ln, line in enumerate(contents.splitlines(), 1):
                at = line.find(needle)
                if at < 0:
                    continue
                if skipped < offset:
                    skipped += 1
                    continue
                if len(matches) == limit:
                    return {
                        "matches": matches,
                        "more": True,
                        "next_offset": offset + limit,
                    }
                start = max(at - 70, 0)
                end = min(len(line), at + len(needle) + 100)
                matches.append(
                    {
                        "path": rel,
                        "line": ln,
                        "column": start + 1,
                        "snippet": line[start:end],
                        "line_clipped": start > 0 or end < len(line),
                    }
                )
        return {"matches": matches, "more": False}

    def read(self, action):
        rel = path_name(action.get("path"))
        lines = self.get(rel).splitlines(keepends=True)
        start = integer(action.get("start", 1), 1, 10_000_000)
        end = integer(action.get("end", start + 99), start, start + MAX_LINE_COUNT - 1)
        selected = "".join(lines[start - 1 : end])
        shown = selected[:MAX_OUTPUT]
        return {
            "path": rel,
            "start": start,
            "end": start + len(shown.splitlines()) - 1,
            "file_lines": len(lines),
            "text": shown,
            "clipped": len(shown) < len(selected),
        }

    def put(self, rel, value):
        if rel not in self.allowed["paths"] and not any(
            fnmatch.fnmatchcase(rel, glob) for glob in self.allowed["globs"]
        ):
            raise RequestError("Write outside the authorized task paths")
        if not isinstance(value, str) or "\0" in value:
            raise RequestError("Expected UTF-8 source text")
        data = value.encode("utf-8")
        if len(data) > MAX_WRITE:
            raise RequestError("Write exceeds the per-file byte limit")
        path = self.actual(rel, creating=True)
        if path.exists() and rel not in self.names:
            raise RequestError("Refusing to replace an unindexed file")
        previous = path.read_bytes() if path.exists() else None
        if previous is not None and (b"\0" in previous or len(previous) > MAX_WRITE):
            raise RequestError("Refusing to overwrite a binary or oversized file")
        if rel not in self.original:
            self.original[rel] = digest(previous) if previous is not None else None
        path.parent.mkdir(parents=True, exist_ok=True)
        mode = stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o644
        # Atomic replacement also keeps immutable hard-linked snapshots independent.
        temp = None
        try:
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as staged:
                temp = Path(staged.name)
                staged.write(data)
            temp.chmod(mode)
            os.replace(temp, path)
        finally:
            if temp:
                temp.unlink(missing_ok=True)
        self.names.add(rel)
        self.text_cache[rel] = value
        return {"path": rel, "bytes": len(data), "changed": data != previous}

    def apply(self, action):
        if not isinstance(action, dict):
            raise RequestError("An action must be an object")
        op = action.get("op")
        if op == "list":
            return self.list(action)
        if op == "search":
            return self.search(action)
        if op == "read":
            return self.read(action)
        if op == "write":
            return self.put(path_name(action.get("path")), action.get("content"))
        if op == "replace":
            rel = path_name(action.get("path"))
            if rel not in self.allowed["paths"] and not any(
                fnmatch.fnmatchcase(rel, g) for g in self.allowed["globs"]
            ):
                raise RequestError("Write outside the authorized task paths")
            old, new = action.get("old"), action.get("new")
            if not isinstance(old, str) or not old or not isinstance(new, str):
                raise RequestError("replace needs nonempty old and string new")
            contents = self.get(rel)
            if contents.count(old) != 1:
                raise RequestError("old must match exactly once")
            return self.put(rel, contents.replace(old, new, 1))
        if op == "finish":
            return {"finished": True}
        raise RequestError("Unknown operation")

    def changes(self):
        return sorted(
            rel
            for rel, before in self.original.items()
            if digest(self.actual(rel).read_bytes()) != before
        )
