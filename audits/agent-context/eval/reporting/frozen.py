"""Read the immutable initial tree, then replay solver edits entirely in memory."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import sys

RUNNER = Path(__file__).resolve().parents[1] / "runner"
sys.path.insert(0, str(RUNNER))
from workspace import (
    MAX_FILE,
    MAX_WRITE,
    RequestError,
    Workspace,
    path_name,
    write_spec,
)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def checkout_conversions(root, names):
    paths = b"".join(path.encode() + b"\0" for path in sorted(names))
    attrs = subprocess.check_output(
        [
            "git",
            "-C",
            str(root),
            "check-attr",
            "-z",
            "--stdin",
            "eol",
            "working-tree-encoding",
            "ident",
            "filter",
        ],
        input=paths,
    ).split(b"\0")
    convert = set()
    auto = (
        subprocess.run(
            ["git", "-C", str(root), "config", "--get", "core.autocrlf"],
            capture_output=True,
            check=False,
        )
        .stdout.strip()
        .lower()
        == b"true"
    )
    for name, attribute, value in zip(attrs[0::3], attrs[1::3], attrs[2::3]):
        active = value not in {b"unset", b"unspecified"}
        if attribute == b"filter" and active:
            raise ValueError(
                "External checkout filters are outside the registered experiment"
            )
        if attribute == b"eol":
            active = value == b"crlf" or (value == b"unspecified" and auto)
        if active:
            convert.add(name.decode())
    return convert


class FrozenWorkspace(Workspace):
    def __init__(self, root, head, writes):
        self.root = root
        self.head = head
        self.allowed = write_spec(writes)
        raw = subprocess.check_output(["git", "-C", str(root), "ls-tree", "-lrz", head])
        self.files = {}
        for token in raw.split(b"\0"):
            if not token:
                continue
            info, name = token.split(b"\t", 1)
            mode, kind, oid, size = info.split()
            try:
                rel = path_name(name.decode())
            except (RequestError, UnicodeError):
                continue
            if kind == b"blob" and mode in (b"100644", b"100755"):
                self.files[rel] = (oid.decode(), int(size))
        self.names = set(self.files)
        self.converted = checkout_conversions(root, self.names)
        self.text_cache = {}
        self.edits = {}
        self.original = {}
        self.cat = subprocess.Popen(
            ["git", "-C", str(root), "cat-file", "--batch"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
        )

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.cat.stdin.close()
        self.cat.stdout.close()
        self.cat.wait(timeout=10)

    def get(self, rel):
        rel = path_name(rel)
        if rel in self.edits:
            return self.edits[rel]
        if rel not in self.files:
            raise RequestError("File is unavailable")
        if rel in self.text_cache:
            value = self.text_cache[rel]
            if isinstance(value, RequestError):
                raise value
            return value
        oid, size = self.files[rel]
        if size > MAX_FILE and rel not in self.converted:
            raise RequestError("File exceeds the text reader limit")
        self.cat.stdin.write((oid + "\n").encode())
        self.cat.stdin.flush()
        header = self.cat.stdout.readline().split()
        if len(header) != 3 or header[0].decode() != oid or int(header[2]) != size:
            raise RuntimeError("Frozen Git blob could not be read")
        data = self.cat.stdout.read(size)
        if len(data) != size or self.cat.stdout.read(1) != b"\n":
            raise RuntimeError("Truncated Git object")
        if rel in self.converted:
            data = subprocess.check_output(
                [
                    "git",
                    "-C",
                    str(self.root),
                    "cat-file",
                    "--filters",
                    "--path=" + rel,
                    oid,
                ]
            )
            if len(data) > MAX_FILE:
                raise RequestError("File exceeds the text reader limit")
        try:
            if b"\0" in data:
                raise RequestError("Binary file")
            result = data.decode("utf-8")
        except UnicodeError:
            result = RequestError("Non-UTF-8 file")
        except RequestError as error:
            result = error
        self.text_cache[rel] = result
        if isinstance(result, RequestError):
            raise result
        return result

    def put(self, rel, value):
        import fnmatch

        if rel not in self.allowed["paths"] and not any(
            fnmatch.fnmatchcase(rel, g) for g in self.allowed["globs"]
        ):
            raise RequestError("Write outside the authorized task paths")
        if not isinstance(value, str) or "\0" in value:
            raise RequestError("Expected UTF-8 source text")
        raw = value.encode()
        if len(raw) > MAX_WRITE:
            raise RequestError("Write exceeds the per-file byte limit")
        before = self.get(rel) if rel in self.names else None
        if before is not None and len(before.encode()) > MAX_WRITE:
            raise RequestError("Refusing to overwrite a binary or oversized file")
        self.original.setdefault(rel, before)
        self.edits[rel] = value
        self.names.add(rel)
        return {"path": rel, "bytes": len(raw), "changed": value != before}

    def changes(self):
        return sorted(
            rel for rel, old in self.original.items() if self.edits[rel] != old
        )
