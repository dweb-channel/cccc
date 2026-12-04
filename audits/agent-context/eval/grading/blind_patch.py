"""Create the review patch without modifying the submission index or reading its history."""

import os
import re
import subprocess


GIT_ENV = {
    "PATH": os.environ.get("PATH", os.defpath),
    "LC_ALL": "C",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_OPTIONAL_LOCKS": "0",
    "GIT_TERMINAL_PROMPT": "0",
}

HEX_ID = re.compile(
    r"(?<![0-9a-z])(?=[a-f0-9]{7,64}(?![0-9a-z]))(?=[a-f0-9]*[a-f])[a-f0-9]{7,64}", re.I
)
LOCAL_PATH = re.compile(
    r"""(?:file://)?(?:/(?:Users|home|private/(?:tmp|var)|tmp|var/(?:tmp|folders)|Volumes|mnt|workspace)/|[A-Za-z]:[\\/](?:Users|Temp|workspace)[\\/])[^\s"'<>|,;)\]]+""",
    re.I,
)
PROVENANCE_NOTE = re.compile(
    r"^(?:(?:[+\- ]\s*)?(?://|#|/\*|\*|<!--)\s*)?"
    r"(?:signed-off-by:|co-authored-by:|reviewed-by:|author:|(?:git )?notes?:|"
    r"(?:experiment|ablation|evaluation|trial|solver|condition|treatment|branch|commit|revision|session)"
    r"\s*(?:notes?|metadata|provenance|id)?\s*[:=])",
    re.I,
)
TREATMENTS = re.compile(
    r"\b(?:condition|treatment|study arm|ablation arm|experimental branch|variant)[\s:_=-]+[ABC]\b|"
    r"\b(?:full current instructions|domain-only instructions|minimal root instructions)\b",
    re.I,
)


def git(checkout, *args, allow_difference=False):
    result = subprocess.run(
        [
            "git",
            "-c",
            "core.hooksPath=" + os.devnull,
            "-c",
            "color.ui=false",
            "-C",
            str(checkout),
            *args,
        ],
        env=GIT_ENV,
        capture_output=True,
        check=False,
        timeout=30,
    )
    if result.returncode not in ({0, 1} if allow_difference else {0}):
        raise RuntimeError(
            f"Git materialization failed in {args[0]} (status {result.returncode})"
        )
    return result.stdout.decode("utf-8", errors="strict")


def redactor(checkout, dest):
    branch = git(checkout, "branch", "--show-current").strip()
    revision = git(checkout, "rev-parse", "HEAD").strip()
    replacements = {str(checkout.resolve()): ".", str(dest.resolve()): "."}
    if len(branch) >= 6 and branch not in {"main", "master", "trunk", "HEAD"}:
        replacements[branch] = "[branch]"
    roots = sorted(replacements, key=len, reverse=True)
    known_id = re.compile(
        r"(?<![0-9a-f])(?:"
        + "|".join(revision[:i] for i in range(len(revision), 6, -1))
        + r")(?![0-9a-f])",
        re.I,
    )

    def redact(text):
        for token in roots:
            text = text.replace(token, replacements[token])
        text = re.sub(r"refs/(?:heads|remotes|tags)/[^\s\"'<>|,;)]+", "[git-ref]", text)
        text = known_id.sub("[revision]", text)
        text = HEX_ID.sub("[revision]", text)
        text = LOCAL_PATH.sub("[local-path]", text)
        text = TREATMENTS.sub("[provenance]", text)
        return text

    return redact


def anonymous_patch(checkout, allowed, redact, base="HEAD"):
    # HEAD includes staged changes in the ordinary diff; --others also captures
    # new source and tests the contributor left untracked.
    base = git(
        checkout, "rev-parse", "--verify", "--end-of-options", base + "^{commit}"
    ).strip()
    changed = set(
        filter(
            None,
            git(
                checkout, "diff", "--no-renames", "--name-only", "-z", base, "--"
            ).split("\0"),
        )
    )
    untracked = set(
        filter(
            None,
            git(checkout, "ls-files", "--others", "--exclude-standard", "-z").split(
                "\0"
            ),
        )
    )
    unexpected = (changed | untracked) - set(allowed)
    if unexpected:
        raise RuntimeError(
            f"Submission contains {len(unexpected)} change(s) outside the predeclared write scope"
        )
    for path in changed | untracked:
        local = checkout / path
        if local.is_symlink():
            raise ValueError("Evaluation inputs must be ordinary source files")
        if local.exists():
            raw = local.read_bytes()
            if b"\0" in raw:
                raise ValueError(
                    "Binary diff in the predeclared text-only source scope"
                )
            raw.decode("utf-8")
    options = ("--no-color", "--no-ext-diff", "--no-textconv", "--no-renames")
    patches = []
    if changed:
        patches.append(git(checkout, "diff", *options, base, "--", *sorted(changed)))
    for path in sorted(untracked):
        patches.append(
            git(
                checkout,
                "diff",
                "--no-index",
                *options,
                "--",
                os.devnull,
                path,
                allow_difference=True,
            )
        )
    cleaned = []
    for line in "".join(patches).splitlines():
        if re.match(r"^index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]+)?$", line):
            continue
        if PROVENANCE_NOTE.match(line):
            prefix = line[0] if line and line[0] in "+- " else ""
            cleaned.append(prefix + "[redacted provenance]")
        else:
            cleaned.append(redact(line))
    return "\n".join(cleaned) + ("\n" if cleaned else "")
