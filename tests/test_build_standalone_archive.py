from __future__ import annotations

import hashlib
import tarfile
import zipfile
from pathlib import Path

import pytest

from scripts.build_standalone_archive import build


def _project(root: Path) -> None:
    root.joinpath("Cargo.toml").write_text(
        '[workspace.package]\nversion = "0.4.36-rc1"\n',
        encoding="utf-8",
    )
    root.joinpath("LICENSE").write_text("license\n", encoding="utf-8")
    root.joinpath("README.md").write_text("readme\n", encoding="utf-8")
    root.joinpath("docs").mkdir()
    root.joinpath("docs/rust-migration.md").write_text("migration\n", encoding="utf-8")


def archived_executable(archive: Path, member: str) -> bytes:
    if archive.suffix == ".zip":
        with zipfile.ZipFile(archive) as opened:
            return opened.read(member)
    with tarfile.open(archive, "r:gz") as opened:
        stream = opened.extractfile(member)
        assert stream is not None, member
        return stream.read()


@pytest.mark.parametrize(
    ("target", "suffix", "executable"),
    [
        ("x86_64-unknown-linux-gnu", ".tar.gz", "cccc"),
        ("x86_64-pc-windows-msvc", ".zip", "cccc.exe"),
    ],
)
def test_local_rebuilds_preserve_the_release_archive(
    tmp_path: Path, target: str, suffix: str, executable: str
) -> None:
    _project(tmp_path)
    binary = tmp_path / executable
    dist = tmp_path / "dist"
    package = f"cccc-v0.4.36-rc1-{target}"
    member = f"{package}/{executable}"

    binary.write_bytes(b"release build")
    release = build(binary, dist, target=target, root=tmp_path)
    assert release.name == package + suffix
    assert archived_executable(release, member) == b"release build"
    kept = release.read_bytes()

    binary.write_bytes(b"first local build")
    with pytest.raises(ValueError, match="already exists"):
        build(binary, dist, target=target, root=tmp_path)
    local = build(binary, dist, target=target, root=tmp_path, label="local")
    first = build(binary, dist, target=target, root=tmp_path, label="994415c1-dirty")
    binary.write_bytes(b"second local build")
    rebuilt = build(binary, dist, target=target, root=tmp_path, label="994415c1-dirty")

    assert local.name == f"cccc-v0.4.36-rc1+local-{target}{suffix}"
    assert archived_executable(local, member) == b"first local build"
    assert first == rebuilt
    assert rebuilt.name == f"cccc-v0.4.36-rc1+994415c1-dirty-{target}{suffix}"
    assert archived_executable(rebuilt, member) == b"second local build"
    assert release.read_bytes() == kept


def test_builds_the_supported_macos_archive(tmp_path: Path) -> None:
    _project(tmp_path)
    binary = tmp_path / "cccc"
    binary.write_bytes(b"release executable")
    target = "aarch64-apple-darwin"
    package = f"cccc-v0.4.36-rc1-{target}"
    archive = build(binary, tmp_path / "dist", target=target, root=tmp_path)
    assert archive.name == package + ".tar.gz"
    assert archived_executable(archive, package + "/cccc") == binary.read_bytes()


def test_archive_is_reproducible(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _project(tmp_path)
    binary = tmp_path / "cccc"
    binary.write_bytes(b"deterministic")
    monkeypatch.setenv("SOURCE_DATE_EPOCH", "1770000000")

    first = build(
        binary, tmp_path / "first", target="x86_64-unknown-linux-gnu", root=tmp_path
    )
    second = build(
        binary, tmp_path / "second", target="x86_64-unknown-linux-gnu", root=tmp_path
    )

    assert (
        hashlib.sha256(first.read_bytes()).digest()
        == hashlib.sha256(second.read_bytes()).digest()
    )


def test_rejects_retired_macos_intel_target(tmp_path: Path) -> None:
    _project(tmp_path)
    binary = tmp_path / "cccc"
    binary.write_bytes(b"retired target")
    with pytest.raises(ValueError, match="unsupported release target"):
        build(binary, tmp_path / "dist", target="x86_64-apple-darwin", root=tmp_path)


def test_rejects_labels_outside_the_file_name_contract(tmp_path: Path) -> None:
    _project(tmp_path)
    binary = tmp_path / "cccc"
    binary.write_bytes(b"local build")
    dist = tmp_path / "dist"
    for label in ("", "-dirty", "../escape", "a/b", "a b"):
        with pytest.raises(ValueError, match="invalid archive label"):
            build(binary, dist, target="x86_64-unknown-linux-gnu", root=tmp_path, label=label)
        assert not dist.exists(), label
