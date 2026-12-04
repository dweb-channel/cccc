"""Validate evidence archive member names and scan text payloads without logging matched secrets."""

from __future__ import annotations
from collections import Counter
import gzip
import hashlib
import io
import os
from pathlib import PurePosixPath
import re
import tarfile
import zipfile

LIMIT = 250 * 1024 * 1024
FORBIDDEN = {
    "node_modules",
    "target",
    "checkout",
    ".git",
    ".ssh",
    ".gnupg",
    ".aws",
    ".venv",
    "__pycache__",
}
SENSITIVE_NAMES = {
    ".env",
    ".npmrc",
    ".netrc",
    "auth.json",
    "credentials.json",
    "settings.local.json",
    "id_rsa",
    "id_ed25519",
}
PREFIXES = {
    "provider_key": rb"\b(?:sk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{30,}|AIza[0-9A-Za-z_-]{35}|ya29\.[0-9A-Za-z_-]{25,})\b",
    "vcs_or_chat_token": rb"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|xox[bpars]-[A-Za-z0-9-]{25,})\b",
    "aws_access_key": rb"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
    "private_key_payload": rb"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----\s+[A-Za-z0-9+/=]{45,}",
    "literal_bearer": rb"(?i)\bauthorization\s*:\s*bearer\s+[A-Za-z0-9_-]{28,}(?:\.[A-Za-z0-9_-]+)*",
}
PATTERNS = {n: re.compile(p) for n, p in PREFIXES.items()}


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def safe_name(name, private_paths=()):
    p = PurePosixPath(name)
    if (
        not name
        or p.is_absolute()
        or "\\" in name
        or any(ord(c) < 32 for c in name)
        or any(
            part in {"", ".", ".."} or part.lower() in FORBIDDEN
            for part in name.rstrip("/").split("/")
        )
    ):
        raise ValueError("Forbidden evidence member path")
    if (
        p.name.lower() in SENSITIVE_NAMES
        or p.name.lower().startswith(".env.")
        or p.suffix.lower() in {".pem", ".pfx", ".p12", ".key"}
    ):
        raise ValueError("Forbidden credentials filename in evidence")
    if any(name == item or name.endswith("/" + item) for item in private_paths):
        raise ValueError("Private note content is not eligible for packaging")
    return p.as_posix()


class Scanner:
    def __init__(self, private_paths=()):
        self.private_paths = set(private_paths)
        self.stats = Counter()
        self.secrets = [
            value.encode()
            for key, value in os.environ.items()
            if re.search(
                r"(?:^|_)(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET|PASSWORD|PRIVATE_KEY)(?:$|_)",
                key,
                re.I,
            )
            and len(value) >= 16
            and not value.startswith(("/", "~", "$", "<"))
        ]
        self.checked = {}

    def examine(self, name, raw, depth=0):
        safe_name(name, self.private_paths)
        if len(raw) > LIMIT or depth > 5:
            raise ValueError("Evidence exceeds inspection limits")
        identity = (PurePosixPath(name).name.rsplit(".", 1)[-1], digest(raw))
        self.stats["seen_member_occurrences"] += 1
        if identity in self.checked:
            return
        self.checked[identity] = True
        if name.endswith((".tar.gz", ".tgz", ".tar")):
            self.stats["tar_members_inspected_recursively"] += 1
            with tarfile.open(fileobj=io.BytesIO(raw), mode="r:*") as archive:
                seen = set()
                for item in archive:
                    member = safe_name(item.name, self.private_paths)
                    if member in seen:
                        raise ValueError("Duplicate nested tar member")
                    seen.add(member)
                    if item.isdir():
                        continue
                    if not item.isreg() or item.size > LIMIT:
                        raise ValueError("Non-regular or oversized nested tar member")
                    self.examine(member, archive.extractfile(item).read(), depth + 1)
        elif name.endswith(".zip"):
            self.stats["zip_members_inspected_recursively"] += 1
            with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                seen = set()
                for item in archive.infolist():
                    member = safe_name(item.filename.rstrip("/"), self.private_paths)
                    if member in seen:
                        raise ValueError("Duplicate nested zip member")
                    seen.add(member)
                    if item.is_dir():
                        continue
                    if (item.external_attr >> 16) & 0o170000 not in (
                        0,
                        0o100000,
                    ) or item.file_size > LIMIT:
                        raise ValueError("Non-regular or oversized nested zip member")
                    self.examine(member, archive.read(item), depth + 1)
        elif name.endswith(".gz"):
            with gzip.GzipFile(fileobj=io.BytesIO(raw)) as archive:
                content = archive.read(LIMIT + 1)
            if len(content) > LIMIT:
                raise ValueError("Oversized compressed text")
            self.examine(name[:-3], content, depth + 1)
        else:
            self.stats["unique_plain_payloads"] += 1
            self.stats["plain_bytes_checked"] += len(raw)
            for secret in self.secrets:
                if secret in raw:
                    raise ValueError(
                        "Configured credential value in " + name + " (value omitted)"
                    )
            for family, detector in PATTERNS.items():
                matched = detector.search(raw)
                if matched:
                    raise ValueError(
                        "Possible "
                        + family
                        + " in "
                        + name
                        + " (match fingerprint "
                        + digest(matched[0])[:12]
                        + ")"
                    )


def verify_package(path):
    with tarfile.open(path, "r:*") as archive:
        listed = {}
        manifest = None
        seen = set()
        for member in archive:
            key = safe_name(member.name)
            if key in seen or not member.isreg() or member.size > LIMIT:
                raise ValueError("Duplicate, indirect or oversized archive member")
            seen.add(key)
            content = archive.extractfile(member)
            if key == "MANIFEST.sha256":
                manifest = content.read().decode()
                continue
            listed[key] = hashlib.file_digest(content, "sha256").hexdigest()
        if manifest is None:
            raise ValueError("Missing internal SHA-256 manifest")
        desired = {}
        for line in manifest.splitlines():
            checksum, sep, key = line.partition("  ")
            if not sep or not re.fullmatch("[a-f0-9]{64}", checksum) or key in desired:
                raise ValueError("Malformed internal SHA-256 manifest")
            desired[safe_name(key)] = checksum
        if desired != listed:
            raise ValueError("Archive differs from its internal manifest")
    with path.open("rb") as f:
        outer = hashlib.file_digest(f, "sha256").hexdigest()
    return {
        "file": path.name,
        "bytes": path.stat().st_size,
        "sha256": outer,
        "verified_files": len(listed),
        "manifest_sha256": digest(manifest.encode()),
    }
