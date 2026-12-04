from pathlib import Path
import os
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
CHECK = ROOT / "scripts/check_crate_boundaries.py"


def make_workspace(root: Path, *, forbidden: bool) -> None:
    packages = {
        "cccc-contracts": "wire",
        "cccc-core": "store",
        "cccc-web": "browser",
        "cccc-cli": "entry",
        "cccc-mcp": "tools",
        "cccc-daemon": "providers",
        "support": "support",
    }
    (root / "Cargo.toml").write_text(
        '[workspace]\nresolver = "2"\nmembers = ['
        + ", ".join(f'"crates/{name}"' for name in packages)
        + ']\n[workspace.package]\nversion = "1.3.0"\n'
        + '[workspace.dependencies]\nscreen = { package = "browser", path = "crates/cccc-web" }\n',
        encoding="utf-8",
    )
    dependencies = {
        "cccc-contracts": '[dependencies]\nsupport = { path = "../support" }\n',
        "cccc-web": '[dependencies]\nwire = { path = "../cccc-contracts" }\n',
        "cccc-mcp": '[dev-dependencies]\nentry = { path = "../cccc-cli" }\n',
    }
    if forbidden:
        dependencies["cccc-contracts"] += (
            '[target.\'cfg(windows)\'.build-dependencies]\n'
            'bridge = { package = "providers", path = "../cccc-daemon" }\n'
        )
        dependencies["cccc-core"] = (
            '[dependencies]\nscreen = { workspace = true, optional = true }\n'
            '[dev-dependencies]\nlauncher = { package = "entry", path = "../cccc-cli" }\n'
        )
    for directory, name in packages.items():
        package = root / "crates" / directory
        (package / "src").mkdir(parents=True)
        (package / "Cargo.toml").write_text(
            f'[package]\nname = "{name}"\nversion.workspace = true\nedition = "2021"\n'
            + dependencies.get(directory, ""),
            encoding="utf-8",
        )
        (package / "src/lib.rs").write_text("pub fn value() -> u8 { 1 }\n", encoding="utf-8")


def lint(directory: Path) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(CHECK), "--root", str(directory)],
        capture_output=True, text=True, check=False,
    )


class CrateBoundariesTest(unittest.TestCase):
    def test_product_workspace_satisfies_its_declared_boundaries(self):
        result = lint(ROOT)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_checks_real_direct_dependencies_even_when_optional_renamed_or_off_target(self):
        with tempfile.TemporaryDirectory() as tmp:
            parent = Path(tmp)
            for forbidden in (False, True):
                work = parent / str(forbidden)
                work.mkdir()
                make_workspace(work, forbidden=forbidden)
                compiled = subprocess.run(
                    ["cargo", "check", "--workspace", "--all-targets", "--all-features", "--offline"],
                    cwd=work, capture_output=True, text=True, check=False,
                    env={**os.environ, "CARGO_TARGET_DIR": str(work / "target")},
                )
                self.assertEqual(compiled.returncode, 0, compiled.stderr)
                result = lint(work)
                if not forbidden:
                    self.assertEqual(result.returncode, 0, result.stderr)
                else:
                    self.assertEqual(result.returncode, 1, result.stderr)
                    self.assertEqual(set(result.stderr.splitlines()), {
                        "cccc-contracts -> cccc-daemon (build, cfg(windows), bridge)",
                        "cccc-core -> cccc-cli (dev, all targets, launcher)",
                        "cccc-core -> cccc-web (normal, all targets, screen)",
                    })


if __name__ == "__main__":
    unittest.main()
