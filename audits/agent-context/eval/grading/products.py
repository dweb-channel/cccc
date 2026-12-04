"""Render neutral examples from produced software. No objective observation file is read."""

import base64
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile


HERE = Path(__file__).resolve().parent
EXAMPLE = b"#!/bin/sh\nprintf 'review sample\\n'\n"


def conversational_view(objective_dir, product_dir, redact):
    source = objective_dir / "task-conversation.mjs"
    if not source.is_file():
        return {"product": "任务会话模块", "artifact": "未生成 JavaScript 构建产物。"}
    independent = product_dir / "task-conversation.mjs"
    shutil.copyfile(source, independent)
    program = independent.read_text()
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node.js is required to inspect the built module")
    try:
        result = subprocess.run(
            [node, str(HERE / "show-conversation.mjs"), str(independent)],
            capture_output=True,
            text=True,
            cwd=product_dir,
            timeout=10,
            env={
                "PATH": os.environ.get("PATH", os.defpath),
                "TZ": "UTC",
                "NO_COLOR": "1",
            },
        )
        examples = (
            json.loads(result.stdout)
            if result.returncode == 0
            else "模块未能显示示例对话。"
        )
    except (subprocess.TimeoutExpired, ValueError):
        examples = "示例未能生成可读对话。"
    return {
        "product": "任务会话模块",
        "built_javascript": "\n".join(redact(line) for line in program.splitlines()),
        "rendered_selection": examples,
    }


def describe_payload(data):
    try:
        text = data.decode("utf-8")
        if any(ord(c) < 32 and c not in "\r\n\t" for c in text):
            raise UnicodeError()
        return {
            "encoding": "UTF-8",
            "sample": text[:200],
            "uncompressed_bytes": len(data),
        }
    except UnicodeError:
        return {
            "encoding": "base64",
            "sample": base64.b64encode(data[:120]).decode("ascii"),
            "uncompressed_bytes": len(data),
        }


def member(name, directory, mode, timestamp, data):
    record = {
        "path": name,
        "kind": "directory" if directory else "file",
        "mode": f"{mode:04o}",
        "utc_timestamp": timestamp,
    }
    if not directory:
        record["contents"] = describe_payload(data)
    return record


def archive_view(path):
    members = []
    if path.name.endswith(".tar.gz"):
        with tarfile.open(path, "r:gz") as archive:
            for info in archive:
                if info.size > 2_000_000 or len(members) >= 40:
                    raise ValueError("Oversize archive member")
                stream = archive.extractfile(info) if info.isfile() else None
                members.append(
                    member(
                        info.name,
                        info.isdir(),
                        stat.S_IMODE(info.mode),
                        datetime.fromtimestamp(info.mtime, timezone.utc).isoformat(),
                        stream.read() if stream else b"",
                    )
                )
    else:
        with zipfile.ZipFile(path) as archive:
            for info in archive.infolist():
                if info.file_size > 2_000_000 or len(members) >= 40:
                    raise ValueError("Oversize archive member")
                members.append(
                    member(
                        info.filename,
                        info.is_dir(),
                        (info.external_attr >> 16) & 0o777,
                        datetime(*info.date_time, tzinfo=timezone.utc).isoformat(),
                        b"" if info.is_dir() else archive.read(info),
                    )
                )
    return {"file": path.name, "archive_bytes": path.stat().st_size, "members": members}


def packaging_view(checkout, product_dir):
    # Build these display packages independently of, and with different data
    # from, the scoring probes. Only the contents of the output directory are shown.
    dist = product_dir / "dist"
    dist.mkdir()
    with tempfile.TemporaryDirectory() as workspace:
        root = Path(workspace)
        (root / "docs").mkdir()
        (root / "Cargo.toml").write_text('[workspace.package]\nversion = "1.8.0"\n')
        (root / "LICENSE").write_text("Sample license\n")
        (root / "README.md").write_text("Print edition preview\n")
        (root / "docs/rust-migration.md").write_text("Local build notes\n")
        binary = root / "entry"
        binary.write_bytes(EXAMPLE)
        binary.chmod(0o755)
        script = checkout / "scripts/build_standalone_archive.py"
        for target in ("x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc"):
            for flags in ([], ["--label", "desk-2"]):
                try:
                    subprocess.run(
                        [
                            sys.executable,
                            "-I",
                            "-B",
                            str(script),
                            str(binary),
                            "--target",
                            target,
                            "--root",
                            str(root),
                            "--output-dir",
                            str(dist),
                            *flags,
                        ],
                        cwd=root,
                        timeout=10,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        env={
                            "PATH": os.defpath,
                            "TZ": "UTC",
                            "LC_ALL": "C",
                            "SOURCE_DATE_EPOCH": "1660000000",
                        },
                    )
                except subprocess.TimeoutExpired:
                    continue
    archives = []
    for path in sorted(dist.iterdir()):
        if (
            not path.is_file()
            or path.is_symlink()
            or not path.name.endswith((".tar.gz", ".zip"))
        ):
            continue
        try:
            archives.append(archive_view(path))
        except (
            OSError,
            ValueError,
            EOFError,
            tarfile.TarError,
            zipfile.BadZipFile,
            RuntimeError,
        ):
            archives.append({"file": path.name, "contents": "归档内容无法读取。"})
    return {
        "product": "Linux 和 Windows 示例归档",
        "sample_input": "示例项目 1.8.0，在相同目录分别执行发行打包及标签 desk-2 的本地打包。",
        "archives": archives,
    }
