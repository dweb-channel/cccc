from __future__ import annotations

import hashlib
import io
import stat
import tarfile
import zipfile
from pathlib import Path

import pytest

from scripts.verify_release_set import ARCHIVE_SUFFIXES, SUPPORT_FILES, verify


CARGO_VERSION = "0.4.36-rc1"
WINDOWS = "x86_64-pc-windows-msvc"


def _archive(path: Path, *, package: str, binary: bytes, windows: bool) -> None:
    member = f"{package}/{'cccc.exe' if windows else 'cccc'}"
    files = {
        member: binary,
        f"{package}/LICENSE": b"license\n",
        f"{package}/README.md": b"readme\n",
        f"{package}/rust-migration.md": b"migration\n",
    }
    if windows:
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr(f"{package}/", b"")
            for name, data in files.items():
                archive.writestr(name, data)
        return
    with tarfile.open(path, "w:gz") as archive:
        directory = tarfile.TarInfo(package)
        directory.type = tarfile.DIRTYPE
        directory.mode = 0o755
        archive.addfile(directory)
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o755 if name == member else 0o644
            archive.addfile(info, io.BytesIO(data))


def _checksums(directory: Path) -> None:
    lines = [
        f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}"
        for path in sorted(directory.glob("cccc-v*"))
    ]
    directory.joinpath("SHA256SUMS").write_text("\n".join(lines) + "\n", encoding="utf-8")


def _complete_set(directory: Path) -> None:
    for target, suffix in ARCHIVE_SUFFIXES.items():
        package = f"cccc-v{CARGO_VERSION}-{target}"
        _archive(
            directory / f"{package}{suffix}",
            package=package,
            binary=f"{target}-binary".encode(),
            windows=target == WINDOWS,
        )
    directory.joinpath("install.sh").write_text(
        f'#!/usr/bin/env sh\nDEFAULT_VERSION="{CARGO_VERSION}"\n', encoding="utf-8"
    )
    directory.joinpath("install.ps1").write_text(
        f'[CmdletBinding()]\n$defaultVersion = "{CARGO_VERSION}"\n', encoding="utf-8"
    )
    _checksums(directory)


def test_accepts_three_archives_with_their_checksums_and_installers(tmp_path: Path) -> None:
    _complete_set(tmp_path)
    verify(tmp_path, cargo_version=CARGO_VERSION)


def test_rejects_an_incomplete_distribution_set(tmp_path: Path) -> None:
    _complete_set(tmp_path)
    tmp_path.joinpath(f"cccc-v{CARGO_VERSION}-{WINDOWS}.zip").unlink()

    with pytest.raises(ValueError, match="exactly three archives"):
        verify(tmp_path, cargo_version=CARGO_VERSION)


def test_rejects_a_python_wheel_in_the_release_set(tmp_path: Path) -> None:
    # CCCC is no longer published to PyPI: a wheel in the release directory is a leftover
    # from a pipeline that should not have produced it, not an optional extra.
    _complete_set(tmp_path)
    tmp_path.joinpath("cccc_pair-0.4.36rc1-py3-none-win_amd64.whl").write_bytes(b"wheel")

    with pytest.raises(ValueError, match="unexpected=.*\\.whl"):
        verify(tmp_path, cargo_version=CARGO_VERSION)


def test_rejects_an_archive_whose_executable_is_empty(tmp_path: Path) -> None:
    _complete_set(tmp_path)
    package = f"cccc-v{CARGO_VERSION}-{WINDOWS}"
    _archive(tmp_path / f"{package}.zip", package=package, binary=b"", windows=True)
    _checksums(tmp_path)

    with pytest.raises(ValueError, match="empty CCCC executable"):
        verify(tmp_path, cargo_version=CARGO_VERSION)


def test_rejects_a_checksum_mismatch(tmp_path: Path) -> None:
    _complete_set(tmp_path)
    checksum = tmp_path / "SHA256SUMS"
    lines = checksum.read_text(encoding="utf-8").splitlines()
    digest, filename = lines[0].split("  ", 1)
    replacement = "0" if digest[0] != "0" else "1"
    lines[0] = f"{replacement}{digest[1:]}  {filename}"
    checksum.write_text("\n".join(lines) + "\n", encoding="utf-8")

    with pytest.raises(ValueError, match="SHA256SUMS mismatch"):
        verify(tmp_path, cargo_version=CARGO_VERSION)


def test_rejects_an_archive_with_an_unexpected_member(tmp_path: Path) -> None:
    _complete_set(tmp_path)
    target = "x86_64-pc-windows-msvc"
    package = f"cccc-v{CARGO_VERSION}-{target}"
    archive_path = tmp_path / f"{package}.zip"
    with zipfile.ZipFile(archive_path, "a") as archive:
        archive.writestr(f"{package}/unexpected.dll", b"foreign")
    lines = []
    for line in (tmp_path / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        if line.endswith(archive_path.name):
            line = f"{hashlib.sha256(archive_path.read_bytes()).hexdigest()}  {archive_path.name}"
        lines.append(line)
    (tmp_path / "SHA256SUMS").write_text("\n".join(lines) + "\n", encoding="utf-8")

    with pytest.raises(ValueError, match="invalid archive layout"):
        verify(tmp_path, cargo_version=CARGO_VERSION)


def test_rejects_a_windows_archive_symlink_member(tmp_path: Path) -> None:
    _complete_set(tmp_path)
    target = "x86_64-pc-windows-msvc"
    package = f"cccc-v{CARGO_VERSION}-{target}"
    archive_path = tmp_path / f"{package}.zip"
    with zipfile.ZipFile(archive_path) as archive:
        entries = [(item, archive.read(item.filename)) for item in archive.infolist()]
    with zipfile.ZipFile(archive_path, "w") as archive:
        for item, data in entries:
            if item.filename == f"{package}/cccc.exe":
                item.create_system = 3
                item.external_attr = (stat.S_IFLNK | 0o777) << 16
            archive.writestr(item, data)
    lines = []
    for line in (tmp_path / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        if line.endswith(archive_path.name):
            line = (
                f"{hashlib.sha256(archive_path.read_bytes()).hexdigest()}  "
                f"{archive_path.name}"
            )
        lines.append(line)
    (tmp_path / "SHA256SUMS").write_text("\n".join(lines) + "\n", encoding="utf-8")

    with pytest.raises(ValueError, match="is not a regular file"):
        verify(tmp_path, cargo_version=CARGO_VERSION)


def test_rejects_an_installer_bound_to_another_release(tmp_path: Path) -> None:
    _complete_set(tmp_path)
    installer = tmp_path / "install.sh"
    installer.write_text(
        installer.read_text(encoding="utf-8").replace(CARGO_VERSION, "9.9.9"),
        encoding="utf-8",
    )

    with pytest.raises(ValueError, match="install.sh is not bound"):
        verify(tmp_path, cargo_version=CARGO_VERSION)


def test_support_file_contract_is_explicit() -> None:
    assert SUPPORT_FILES == {"SHA256SUMS", "install.sh", "install.ps1"}
