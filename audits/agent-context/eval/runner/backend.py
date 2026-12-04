"""Command-line adapters return only visible model text and allowlisted accounting."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path


class BackendError(Exception):
    pass


@dataclass(frozen=True)
class Reply:
    text: str
    models: tuple[str, ...]
    usage: dict


def safe_environment():
    keep = {
        "HOME",
        "USER",
        "PATH",
        "TMPDIR",
        "TMP",
        "TEMP",
        "LANG",
        "LC_ALL",
        "TERM",
        "SHELL",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "REQUESTS_CA_BUNDLE",
        "CURL_CA_BUNDLE",
        "CLAUDE_CONFIG_DIR",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
    }
    return {key: value for key, value in os.environ.items() if key.upper() in keep}


def compact_usage(usage):
    if not isinstance(usage, dict):
        return {}
    keys = (
        "input_tokens",
        "output_tokens",
        "cache_read_input_tokens",
        "cache_creation_input_tokens",
    )
    return {k: usage[k] for k in keys if type(usage.get(k)) is int}


def classify_error(text):
    msg = text.lower()
    choices = (
        (
            ("rate limit", "rate_limit", "usage limit", "429", "quota"),
            "quota_or_rate_limit",
        ),
        (
            (
                "unauthorized",
                "authentication",
                "invalid api key",
                "not logged",
                "401",
                "403",
            ),
            "authentication",
        ),
        (("unknown model", "model not found", "does not exist"), "model_unavailable"),
        (
            ("unknown option", "not allowed", "invalid option"),
            "invalid_cli_configuration",
        ),
    )
    return next(
        (code for words, code in choices if any(w in msg for w in words)),
        "provider_failed",
    )


class CommandBackend:
    def __init__(self, model, timeout, adapter=None, effort=None):
        self.model = model
        self.timeout = timeout
        self.effort = effort
        self.adapter = Path(adapter).resolve(strict=True) if adapter else None
        self.claude = None if adapter else shutil.which("claude")
        if self.adapter is None and not self.claude:
            raise ValueError("Claude CLI is unavailable")
        if self.adapter and (
            not self.adapter.is_file() or not os.access(self.adapter, os.X_OK)
        ):
            raise ValueError("The configured adapter must be an executable file")

    def generate(self, system, prompt):
        if self.adapter:
            args = [str(self.adapter)]
            stdin = json.dumps(
                {"system": system, "prompt": prompt, "model": self.model},
                ensure_ascii=False,
            )
        else:
            args = [
                self.claude,
                "-p",
                "--safe-mode",
                "--disable-slash-commands",
                "--tools",
                "",
                "--strict-mcp-config",
                "--mcp-config",
                '{"mcpServers":{}}',
                "--setting-sources",
                "",
                "--no-session-persistence",
                "--output-format",
                "json",
                "--model",
                self.model,
                "--system-prompt",
                system,
            ]
            if self.effort:
                args.extend(["--effort", self.effort])
            stdin = prompt
        with tempfile.TemporaryDirectory(prefix="isolated-model-") as neutral:
            try:
                proc = subprocess.run(
                    args,
                    cwd=neutral,
                    env=safe_environment(),
                    input=stdin,
                    capture_output=True,
                    text=True,
                    timeout=self.timeout,
                    check=False,
                )
            except subprocess.TimeoutExpired:
                raise BackendError("provider_timeout") from None
            except (OSError, UnicodeError):
                raise BackendError("provider_unavailable") from None
        if proc.returncode:
            raise BackendError(classify_error(proc.stdout + proc.stderr))
        try:
            response = json.loads(proc.stdout)
        except ValueError:
            raise BackendError("provider_output_was_not_json") from None
        if not isinstance(response, dict):
            raise BackendError("unexpected_provider_envelope")
        if response.get("is_error"):
            raise BackendError(classify_error(str(response.get("result", ""))))
        visible = response.get("text" if self.adapter else "result")
        if not isinstance(visible, str) or not visible.strip():
            raise BackendError("empty_visible_model_output")
        if len(visible) > 230_000:
            raise BackendError("visible_model_output_exceeded_limit")
        if self.adapter:
            ids = [response.get("model")]
        else:
            ids = list(response.get("modelUsage") or {})
        models = tuple(
            x for x in ids if isinstance(x, str) and re.fullmatch(r"[\w./:-]{1,160}", x)
        )
        return Reply(visible, models, compact_usage(response.get("usage")))
