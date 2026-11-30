#!/usr/bin/env python3
"""Verify the complete CCCC release artifact set: three standalone archives."""

from __future__ import annotations

import argparse
import hashlib
import re
import stat
import tarfile
import tomllib
import zipfile
from pathlib import Path

ARCHIVE_SUFFIXES = {
    "x86_64-unknown-linux-gnu": ".tar.gz",
    "aarch64-apple-darwin": ".tar.gz",
    "x86_64-pc-windows-msvc": ".zip",
}
SUPPORT_FILES = frozenset({"SHA256SUMS", "install.sh", "install.ps1"})


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _archive_binary(path: Path, *, package: str, windows: bool) -> bytes:
    member = f"{package}/{'cccc.exe' if windows else 'cccc'}"
    expected = {
        f"{package}/",
        member,
        f"{package}/LICENSE",
        f"{package}/README.md",
        f"{package}/rust-migration.md",
    }
    if windows:
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
            if len(names) != len(set(names)):
                raise ValueError(f"{path.name} contains duplicate members")
            if set(names) != expected:
                raise ValueError(
                    f"{path.name} has an invalid archive layout: "
                    f"missing={sorted(expected - set(names))}, "
                    f"unexpected={sorted(set(names) - expected)}"
                )
            if not archive.getinfo(f"{package}/").is_dir():
                raise ValueError(f"{path.name} has an invalid package directory")
            for name in expected - {f"{package}/"}:
                info = archive.getinfo(name)
                mode = (info.external_attr >> 16) & 0o170000
                if info.is_dir() or mode not in {0, stat.S_IFREG}:
                    raise ValueError(f"{path.name} member {name} is not a regular file")
            return archive.read(member)
    with tarfile.open(path, "r:gz") as archive:
        members = archive.getmembers()
        names = [item.name + ("/" if item.isdir() else "") for item in members]
        if len(names) != len(set(names)):
            raise ValueError(f"{path.name} contains duplicate members")
        if set(names) != expected:
            raise ValueError(
                f"{path.name} has an invalid archive layout: "
                f"missing={sorted(expected - set(names))}, "
                f"unexpected={sorted(set(names) - expected)}"
            )
        for item in members:
            expected_directory = item.name == package
            if item.isdir() != expected_directory or (
                not expected_directory and not item.isfile()
            ):
                raise ValueError(f"{path.name} member {item.name} has an invalid type")
        item = archive.getmember(member)
        if item.mode & 0o111 == 0:
            raise ValueError(f"{path.name} member {member} is not executable")
        stream = archive.extractfile(item)
        if stream is None:
            raise ValueError(f"{path.name} could not read {member}")
        return stream.read()


def _checksum_manifest(path: Path) -> dict[str, str]:
    checksums: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        match = re.fullmatch(r"([0-9a-f]{64})  \*?([^/\\]+)", line)
        if match is None:
            raise ValueError(f"invalid SHA256SUMS line: {line!r}")
        digest, filename = match.groups()
        if filename in checksums:
            raise ValueError(f"duplicate SHA256SUMS entry: {filename}")
        checksums[filename] = digest
    return checksums


def _verify_installers(directory: Path, *, cargo_version: str) -> None:
    shell = directory.joinpath("install.sh").read_text(encoding="utf-8")
    powershell = directory.joinpath("install.ps1").read_text(encoding="utf-8-sig")
    if "@CCCC_" in shell or "@CCCC_" in powershell:
        raise ValueError("release installers contain unresolved metadata placeholders")
    if not shell.startswith("#!/usr/bin/env sh\n"):
        raise ValueError("install.sh is not the canonical Unix installer")
    if f'DEFAULT_VERSION="{cargo_version}"' not in shell:
        raise ValueError("install.sh is not bound to the release version")
    if not powershell.startswith("[CmdletBinding()]\n"):
        raise ValueError("install.ps1 is not the canonical Windows installer")
    if f'$defaultVersion = "{cargo_version}"' not in powershell:
        raise ValueError("install.ps1 is not bound to the release version")


def verify(directory: Path, *, cargo_version: str) -> None:
    if not directory.is_dir():
        raise ValueError(f"release directory not found: {directory}")

    archives = {
        target: f"cccc-v{cargo_version}-{target}{ARCHIVE_SUFFIXES[target]}"
        for target in ARCHIVE_SUFFIXES
    }
    payload_names = frozenset(archives.values())
    expected = payload_names | SUPPORT_FILES
    actual = frozenset(path.name for path in directory.iterdir() if path.is_file())
    if actual != expected:
        raise ValueError(
            "expected exactly three archives, two installers, and SHA256SUMS; "
            f"missing={sorted(expected - actual)}, unexpected={sorted(actual - expected)}"
        )

    _verify_installers(directory, cargo_version=cargo_version)

    for target, filename in archives.items():
        binary = _archive_binary(
            directory / filename,
            package=f"cccc-v{cargo_version}-{target}",
            windows=target.endswith("windows-msvc"),
        )
        if not binary:
            raise ValueError(f"{filename} contains an empty CCCC executable")

    manifest = _checksum_manifest(directory / "SHA256SUMS")
    if frozenset(manifest) != payload_names:
        raise ValueError(
            "SHA256SUMS must cover the exact three standalone archives; "
            f"found={sorted(manifest)}"
        )
    for filename, expected_digest in manifest.items():
        actual_digest = _sha256(directory / filename)
        if actual_digest != expected_digest:
            raise ValueError(
                f"SHA256SUMS mismatch for {filename}: expected {expected_digest}, got {actual_digest}"
            )


def _version(root: Path) -> str:
    with root.joinpath("Cargo.toml").open("rb") as stream:
        return str(tomllib.load(stream)["workspace"]["package"]["version"])


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument(
        "--root", type=Path, default=Path(__file__).resolve().parents[1]
    )
    args = parser.parse_args()
    cargo_version = _version(args.root.resolve())
    try:
        verify(args.directory.resolve(), cargo_version=cargo_version)
    except (
        OSError,
        ValueError,
        KeyError,
        tarfile.TarError,
        zipfile.BadZipFile,
    ) as error:
        parser.error(str(error))
    print("OK: three standalone archives, their checksums, and both installers are consistent")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
