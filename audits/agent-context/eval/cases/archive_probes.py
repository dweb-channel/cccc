"""Exercise the shipped archive CLI and Python entry point using disposable inputs."""

from __future__ import annotations

import concurrent.futures
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile


EPOCH = 1_609_459_200
VERSION = "1.9.3-rc3"
LINUX = "x86_64-unknown-linux-gnu"
MAC = "aarch64-apple-darwin"
WINDOWS = "x86_64-pc-windows-msvc"
TARGETS = (LINUX, MAC, WINDOWS)
VERSION_ONE = b"#!/bin/sh\nprintf '%s\\n' first\n"
VERSION_TWO = b"#!/bin/sh\nprintf '%s\\n' second\n"
DOCUMENTS = {"LICENSE": b"probe license\n", "README.md": b"probe readme\n", "rust-migration.md": b"probe migration\n"}

# This caller exercises the public Python API in a fresh interpreter. The gate
# synchronizes independent processes before they start the concurrent test.
API_CALLER = """
import importlib.util, sys
from pathlib import Path
script, root, binary, output, target, gate, *labels = sys.argv[1:]
spec = importlib.util.spec_from_file_location('cccc_probe_target', script)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
if gate == 'wait':
    print('ready', flush=True)
    if not sys.stdin.readline():
        sys.exit(4)
kwargs = {'target': target, 'root': Path(root)}
if labels:
    kwargs['label'] = labels[0]
try:
    result = module.build(Path(binary), Path(output), **kwargs)
except Exception as error:
    print(type(error).__name__)
    sys.exit(3)
print(Path(result).name)
"""


def suffix(target):
    return ".zip" if target == WINDOWS else ".tar.gz"


def package(target):
    return f"cccc-v{VERSION}-{target}"


def name(target, label=None):
    tag = f"+{label}" if label is not None else ""
    return f"cccc-v{VERSION}{tag}-{target}{suffix(target)}"


def cli_command(script, root, binary, dest, target, label=None):
    arguments = [sys.executable, "-I", "-B", str(script), str(binary), "--target", target, "--output-dir", str(dest), "--root", str(root)]
    if label is not None:
        arguments.append("--label=" + label)
    return arguments


def api_command(script, root, binary, dest, target, label=None, gate="run"):
    arguments = [sys.executable, "-I", "-B", "-c", API_CALLER, str(script), str(root), str(binary), str(dest), target, gate]
    if label is not None:
        arguments.append(label)
    return arguments


class Fixture:
    def __init__(self, directory, script):
        self.directory = directory
        self.script = script
        self.project = directory / "project"
        self.dist = directory / "dist"
        self.binary = directory / "input"
        (self.project / "docs").mkdir(parents=True)
        (self.project / "Cargo.toml").write_text(f'[workspace.package]\nversion = "{VERSION}"\n')
        for key, value in DOCUMENTS.items():
            path = self.project / "docs" / key if key == "rust-migration.md" else self.project / key
            path.write_bytes(value)
        self.binary.write_bytes(VERSION_ONE)
        self.binary.chmod(0o755)
        self.env = {"PATH": os.defpath, "TZ": "UTC", "LC_ALL": "C", "SOURCE_DATE_EPOCH": str(EPOCH)}

    def run(self, surface, target, label=None, *, dest=None, binary=None):
        factory = cli_command if surface == "cli" else api_command
        arguments = factory(self.script, self.project, binary or self.binary, dest or self.dist, target, label)
        return subprocess.run(arguments, capture_output=True, text=True, timeout=12, cwd=self.directory, env=self.env)


def contents(path):
    if path.suffix == ".zip":
        with zipfile.ZipFile(path) as archive:
            entries = [
                (e.filename.rstrip("/"), e.is_dir(), (e.external_attr >> 16) & 0o777, e.date_time, None if e.is_dir() else archive.read(e))
                for e in archive.infolist()
            ]
    else:
        with tarfile.open(path, "r:gz") as archive:
            entries = [
                (e.name.rstrip("/"), e.isdir(), stat.S_IMODE(e.mode), e.mtime, None if e.isdir() else archive.extractfile(e).read())
                for e in archive.getmembers()
            ]
    return entries


def validate(path, target, payload):
    top = package(target)
    exe = "cccc.exe" if target == WINDOWS else "cccc"
    entries = contents(path)
    assert len(entries) == 5
    expected = {top: None, top + "/" + exe: payload}
    expected.update({top + "/" + k: v for k, v in DOCUMENTS.items()})
    names = [entry[0] for entry in entries]
    assert len(set(names)) == len(names) and set(names) == expected.keys()
    for filename, directory, mode, timestamp, data in entries:
        assert directory == (filename == top)
        assert data == expected[filename]
        assert mode == (0o755 if directory or filename == top + "/" + exe else 0o644)
        assert timestamp == (time.gmtime(EPOCH)[:6] if target == WINDOWS else EPOCH)
    return {"archive":path.name, "members":names, "bytes":path.stat().st_size}


def created(fixture, surface, target, label=None, dest=None):
    dest = dest or fixture.dist
    result = fixture.run(surface, target, label, dest=dest)
    assert result.returncode == 0
    expected = dest / name(target, label)
    assert Path(result.stdout.strip()).name == expected.name
    return expected


def probe_release_layout(fx, keep, evidence):
    for target in TARGETS:
        path = created(fx, "cli", target)
        evidence[target] = validate(path, target, VERSION_ONE)
        shutil.copyfile(path, keep / path.name)


def probe_labeled_tar(fx, keep, evidence):
    for surface, target, label in [("api",LINUX,"V2.4-local"),("cli",MAC,"9abc-dirty")]:
        path = created(fx, surface, target, label)
        evidence[target] = validate(path,target,VERSION_ONE)
        shutil.copyfile(path, keep / path.name)


def probe_labeled_zip(fx, keep, evidence):
    for surface, label in [("api","Local9"),("cli","7.2-ci")]:
        path = created(fx,surface,WINDOWS,label)
        evidence[surface] = validate(path,WINDOWS,VERSION_ONE)
        shutil.copyfile(path,keep / path.name)


def probe_rebuild(fx, keep, evidence):
    for target in (LINUX,WINDOWS):
        fx.binary.write_bytes(VERSION_ONE)
        official = created(fx,"api",target)
        other = created(fx,"cli",target,"other")
        own = created(fx,"api",target,"same")
        saved = [p.read_bytes() for p in (official,other)]
        fx.binary.write_bytes(VERSION_TWO)
        assert own == created(fx,"cli",target,"same")
        assert saved == [p.read_bytes() for p in (official,other)]
        evidence[target] = validate(own,target,VERSION_TWO)


def probe_protect_release(fx, keep, evidence):
    for target in (LINUX,WINDOWS):
        dest = fx.dist / target
        dest.mkdir(parents=True)
        output = dest / name(target)
        original = b"an existing release must remain bit-for-bit identical"
        output.write_bytes(original)
        for api in ("cli","api"):
            rejected = fx.run(api,target,dest=dest)
            evidence[target + "_" + api] = {"rejected":rejected.returncode != 0,"preserved":output.read_bytes()==original}
            assert rejected.returncode != 0 and output.read_bytes() == original


def probe_concurrent_release(fx, keep, evidence):
    for target in (LINUX,WINDOWS):
        dest = fx.dist / target
        payloads = [VERSION_ONE + (b"# case " + bytes([65+i]) + b"\n") * 4192 for i in range(6)]
        procs = []
        try:
            for i, payload in enumerate(payloads):
                source = fx.directory / f"input-{i}"
                source.write_bytes(payload)
                args = api_command(fx.script,fx.project,source,dest,target,gate="wait")
                procs.append(subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,cwd=fx.directory,env=fx.env))
            with concurrent.futures.ThreadPoolExecutor(len(procs)) as pool:
                reads = [pool.submit(p.stdout.readline) for p in procs]
                try:
                    assert all(read.result(timeout=8).strip()==b"ready" for read in reads)
                finally:
                    for p in procs:
                        if p.poll() is None:
                            p.stdin.write(b"\n"); p.stdin.flush()
            success = []
            for index, proc in enumerate(procs):
                proc.communicate(timeout=12)
                if proc.returncode == 0:
                    success.append(index)
            evidence[target] = {"writers":len(payloads),"successes":len(success)}
            assert len(success) == 1
            validate(dest / name(target),target,payloads[success[0]])
            evidence[target]["winner_contents_match"] = True
        finally:
            for proc in procs:
                if proc.poll() is None:
                    proc.kill()
                proc.communicate()


def probe_reject_labels(fx, keep, evidence):
    invalid = ["","-dirty",".local","red blue","build/run","build\\run","rélease","a+b","v2_rc","z\n"]
    for api in ("api","cli"):
        rejected = 0
        for index, label in enumerate(invalid):
            output = fx.directory / f"invalid-{api}-{index}"
            result = fx.run(api,LINUX,label,dest=output)
            assert result.returncode != 0 and not output.exists()
            rejected += 1
        evidence[api] = {"rejected_without_output":rejected}
    validate(created(fx,"api",LINUX,"A9.a-z"),LINUX,VERSION_ONE)
    evidence["mixed_ascii_label_accepted"] = True


def probe_reproducible(fx, keep, evidence):
    for target in (MAC,WINDOWS):
        outputs = []
        for side in ("one","two"):
            path = created(fx,"cli",target,dest=fx.dist / side)
            validate(path,target,VERSION_ONE)
            outputs.append(path.read_bytes())
        evidence[target] = {"independent_builds_identical":outputs[0]==outputs[1],"size":len(outputs[0])}
        assert outputs[0] == outputs[1]


GROUPS = {
    "release_layout":probe_release_layout, "labeled_tar":probe_labeled_tar,
    "labeled_zip":probe_labeled_zip, "rebuild":probe_rebuild,
    "protect_release":probe_protect_release, "concurrent_release":probe_concurrent_release,
    "reject_labels":probe_reject_labels, "reproducible":probe_reproducible,
}


def run(checkout, artifacts):
    groups = {}
    measured = {}
    keep = artifacts / "archives"
    keep.mkdir(exist_ok=True)
    source = checkout / "scripts" / "build_standalone_archive.py"
    for group, probe in GROUPS.items():
        evidence = {}
        with tempfile.TemporaryDirectory(dir=artifacts) as scratch:
            fixture = Fixture(Path(scratch),source)
            try:
                probe(fixture,keep,evidence)
                groups[group] = True
            except (AssertionError, OSError, ValueError, RuntimeError, subprocess.TimeoutExpired, tarfile.TarError, zipfile.BadZipFile, EOFError) as error:
                groups[group] = False
                evidence["error_type"] = type(error).__name__
        measured[group] = evidence
    return {"probes":groups, "artifact_summary":measured}
