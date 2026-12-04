from __future__ import annotations

import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
SCRIPT = REPO_ROOT / "scripts" / "check_release_versions.py"
SPEC = importlib.util.spec_from_file_location("cccc_check_release_versions", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


def _write_workspace(root: Path) -> None:
    version = "0.4.61"
    (root / "Cargo.toml").write_text(
        "[workspace]\n"
        'members = ["crates/cccc-core", "crates/cccc-proxy", "crates/cccc-win", "crates/cccc-cli"]\n\n'
        "[workspace.package]\n"
        f'version = "{version}"\n',
        encoding="utf-8",
    )
    (root / "crates" / "cccc-core").mkdir(parents=True)
    (root / "crates" / "cccc-core" / "Cargo.toml").write_text(
        "[package]\n"
        'name = "cccc-pair-core"\n'
        "version.workspace = true\n\n"
        '[target.\'cfg(windows)\'.dependencies]\n'
        'cccc-win = { path = "../cccc-win" }\n',
        encoding="utf-8",
    )
    (root / "crates" / "cccc-proxy").mkdir(parents=True)
    (root / "crates" / "cccc-proxy" / "Cargo.toml").write_text(
        '[package]\nname = "cccc-proxy"\nversion.workspace = true\n',
        encoding="utf-8",
    )
    (root / "crates" / "cccc-win").mkdir(parents=True)
    (root / "crates" / "cccc-win" / "Cargo.toml").write_text(
        '[package]\nname = "cccc-win"\nversion.workspace = true\n',
        encoding="utf-8",
    )
    (root / "crates" / "cccc-cli").mkdir(parents=True)
    (root / "crates" / "cccc-cli" / "Cargo.toml").write_text(
        '[package]\nname = "cccc"\nversion.workspace = true\n\n'
        "[dependencies]\n"
        f'cccc-core = {{ package = "cccc-pair-core", version = "={version}", path = "../cccc-core" }}\n\n'
        '[target.\'cfg(any(target_os = "macos", windows))\'.dependencies]\n'
        f'cccc-proxy = {{ version = "={version}", path = "../cccc-proxy" }}\n',
        encoding="utf-8",
    )
    (root / "Cargo.lock").write_text(
        "version = 4\n\n"
        f'[[package]]\nname = "cccc-pair-core"\nversion = "{version}"\n\n'
        f'[[package]]\nname = "cccc-proxy"\nversion = "{version}"\n\n'
        f'[[package]]\nname = "cccc-win"\nversion = "{version}"\n\n'
        f'[[package]]\nname = "cccc"\nversion = "{version}"\n',
        encoding="utf-8",
    )


def test_rust_binary_version_accepts_semver_prerelease(tmp_path: Path) -> None:
    binary = tmp_path / "cccc-rust"
    binary.write_bytes(b"native")
    completed = SimpleNamespace(returncode=0, stdout="cccc 0.4.34-rc1\n", stderr="")
    with patch.object(MODULE.subprocess, "run", return_value=completed):
        assert MODULE._rust_binary_version(binary) == "0.4.34-rc1"


def test_rust_binary_version_rejects_failed_probe(tmp_path: Path) -> None:
    binary = tmp_path / "cccc-rust"
    binary.write_bytes(b"native")
    completed = SimpleNamespace(returncode=2, stdout="", stderr="boom")
    with patch.object(MODULE.subprocess, "run", return_value=completed):
        try:
            MODULE._rust_binary_version(binary)
        except ValueError as error:
            assert "exit code 2" in str(error)
        else:
            raise AssertionError("failed binary probe must be rejected")


def test_workspace_parity_rejects_each_independent_manifest_or_lock_drift(tmp_path: Path) -> None:
    _write_workspace(tmp_path)
    cli = tmp_path / "crates/cccc-cli/Cargo.toml"
    cases = [
        (tmp_path / "crates/cccc-core/Cargo.toml", "version.workspace = true", 'version = "0.4.60"',
         "must inherit workspace.package.version"),
        (cli, 'version = "=0.4.61", path = "../cccc-core"', 'version = "=0.4.60", path = "../cccc-core"',
         "internal dependency version mismatch.*cccc-core"),
        (cli, 'version = "=0.4.61", path = "../cccc-proxy"', 'version = "=0.4.60", path = "../cccc-proxy"',
         "internal dependency version mismatch.*cccc-proxy"),
        (tmp_path / "Cargo.lock", 'name = "cccc-pair-core"\nversion = "0.4.61"',
         'name = "cccc-pair-core"\nversion = "0.4.60"', "lockfile version mismatch.*cccc-pair-core"),
    ]
    for file, valid, invalid, diagnostic in cases:
        original = file.read_text(encoding="utf-8")
        assert original.count(valid) == 1, (file, valid)
        file.write_text(original.replace(valid, invalid), encoding="utf-8")
        try:
            with pytest.raises(ValueError, match=diagnostic):
                MODULE.main(["--root", str(tmp_path)])
        finally:
            file.write_text(original, encoding="utf-8")
    assert MODULE.main(["--root", str(tmp_path)]) == 0


def test_explicit_version_flag_validates_the_tag_without_reading_workspace(tmp_path: Path) -> None:
    assert (
        MODULE.main(["--root", str(tmp_path), "--rust-version", "0.5.0-rc3", "--tag", "v0.5.0-rc3"])
        == 0
    )
    with pytest.raises(ValueError, match="tag/version mismatch"):
        MODULE.main(["--root", str(tmp_path), "--rust-version", "0.5.0-rc3", "--tag", "v0.5.0"])


def test_the_release_identity_comes_from_cargo_alone(tmp_path: Path) -> None:
    # No Python package metadata takes part: a workspace without any is a complete release
    # identity, and a stale pyproject version beside it cannot contradict Cargo.
    _write_workspace(tmp_path)
    assert MODULE.main(["--root", str(tmp_path), "--tag", "v0.4.61"]) == 0
    (tmp_path / "pyproject.toml").write_text(
        '[project]\nname = "cccc-pair"\nversion = "9.9.9"\n', encoding="utf-8"
    )
    assert MODULE.main(["--root", str(tmp_path), "--tag", "v0.4.61"]) == 0
