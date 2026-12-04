import os
from pathlib import Path
import shutil
import subprocess

import pytest


ROOT = Path(__file__).resolve().parents[1]
BUILD_SCRIPT_RAN = "build-script-ran"


def _checkout(root: Path, name: str, *, packaged: bool) -> Path:
    package = root / name / "crates/cccc-web"
    (package / "src").mkdir(parents=True)
    (package / "Cargo.toml").write_text(
        '[package]\nname="web-assets-probe"\nversion="0.1.0"\nedition="2024"\n'
        "[workspace]\n",
        encoding="utf-8",
    )
    shutil.copyfile(ROOT / "crates/cccc-web/build.rs", package / "build.rs")
    # This dependency-free probe isolates asset paths/cache reuse. The real
    # fingerprint emitter is exercised by the executable identity tests. The
    # stand-in marks each build-script run in the package directory, outside
    # the paths the script watches.
    identity = package.parent / "cccc-core/build_support"
    identity.mkdir(parents=True)
    (identity / "mod.rs").write_text(
        "pub fn emit(_: &std::path::Path) -> std::io::Result<()> {\n"
        f'    std::fs::write("{BUILD_SCRIPT_RAN}", "")\n'
        "}\n",
        encoding="utf-8",
    )
    # Resolve relative paths from the package root, as RustEmbed does. Absolute
    # paths also work, so the previous cross-checkout bug fails on wrong content.
    (package / "embedded.rs").write_text(
        'pub const PAGE: &str = include_str!(concat!(env!("CCCC_WEB_DIST_DIR"), '
        '"/index.html"));\n',
        encoding="utf-8",
    )
    (package / "src/main.rs").write_text(
        '#[path="../embedded.rs"] mod embedded;\n'
        f'fn main() {{ print!("backend_{name}:{{}}", embedded::PAGE); }}\n',
        encoding="utf-8",
    )
    if packaged:
        dist = package / "assets/web-dist"
    else:
        web = package.parent.parent / "web"
        for directory in ("src", "public"):
            (web / directory).mkdir(parents=True)
        for file in (
            "index.html",
            "package.json",
            "package-lock.json",
            "components.json",
            "postcss.config.cjs",
            "tailwind.config.ts",
            "tsconfig.json",
            "vite.config.ts",
        ):
            (web / file).write_text("{}", encoding="utf-8")
        dist = web / "dist"
    dist.mkdir(parents=True)
    # A ready frontend avoids invoking npm; this test exercises Cargo's real
    # dependency tracking and embedding, with no registry or provider dependency.
    (dist / "index.html").write_text(f"frontend_{name}", encoding="utf-8")
    return package


def test_shared_cargo_cache_embeds_the_current_checkout(tmp_path: Path) -> None:
    cargo = shutil.which("cargo")
    if cargo is None or shutil.which("rustc") is None:
        pytest.skip("the build-cache regression requires cargo and rustc")
    env = {**os.environ, "CARGO_TARGET_DIR": str(tmp_path / "target")}
    env.pop("CCCC_FORCE_WEB_BUILD", None)

    def build(package: Path) -> str:
        result = subprocess.run(
            [cargo, "run", "--offline", "--release", "--quiet", "--manifest-path", str(package / "Cargo.toml")],
            cwd=tmp_path, env=env, check=True, capture_output=True, text=True, timeout=60,
        )
        return result.stdout

    for layout in ("source", "packaged"):
        packaged = layout == "packaged"
        first_name, second_name = f"{layout}_first", f"{layout}_second"
        first = _checkout(tmp_path, first_name, packaged=packaged)
        second = _checkout(tmp_path, second_name, packaged=packaged)

        def frontend(package: Path) -> Path:
            directory = package / "assets/web-dist" if packaged else package.parent.parent / "web/dist"
            return directory / "index.html"

        assert build(first) == f"backend_{first_name}:frontend_{first_name}"
        # A backend update must use the assets that already existed in its checkout.
        main = second / "src/main.rs"
        main.write_text(main.read_text(encoding="utf-8") + "// Backend changed.\n", encoding="utf-8")
        assert build(second) == f"backend_{second_name}:frontend_{second_name}"

        for package, name in ((first, first_name), (second, second_name)):
            frontend(package).write_text(f"frontend_{name}_updated", encoding="utf-8")
            assert build(package) == f"backend_{name}:frontend_{name}_updated"

        marker = second / BUILD_SCRIPT_RAN
        marker.unlink()
        assert build(second) == f"backend_{second_name}:frontend_{second_name}_updated"
        assert not marker.exists(), f"unchanged {layout} builds stay cached"
