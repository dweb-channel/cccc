# Getting Started

Get CCCC running in 10 minutes.

## Choose Your Approach

CCCC offers three ways to get started:

<div class="vp-card-container">

### [Web UI Quick Start](./web)

**Recommended for most users**

- Visual interface for managing agents
- Point-and-click configuration
- Real-time terminal view
- Mobile-friendly

### [CLI Quick Start](./cli)

[English](./cli) · [简体中文](./cli-zh) · [日本語](./cli-ja)

**For terminal enthusiasts**

- Full control via command line
- Scriptable and automatable
- Great for CI/CD integration
- Power user features

### [Docker Deployment](./docker)

**For servers and teams**

- One-command deployment
- Pre-installed AI agent CLIs
- Persistent data with volumes
- Docker Compose and K8s ready

</div>

## Prerequisites

The website installer does not require Python or a Rust toolchain. You need
Linux x86-64 with glibc 2.28+, Apple Silicon macOS 11+, or Windows x86-64, plus
at least one AI agent CLI. CCCC v0.4.37 is the final archived release for Intel
Macs.

- At least one AI agent CLI:
  - [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (recommended)
  - [Codex CLI](https://github.com/openai/codex)
  - [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference)
  - [Cursor CLI](https://cursor.com/docs/cli/overview)
  - [Devin CLI](https://docs.devin.ai/cli)
  - [Kiro CLI](https://kiro.dev/docs/cli/)
  - [Kilo Code CLI](https://kilo.ai/docs/code-with-ai/platforms/cli)
  - [Antigravity CLI](https://antigravity.google/docs/cli-overview)
  - [Kimi Code](https://github.com/MoonshotAI/kimi-code)
  - Plus Cline, Droid, Amp, Auggie, Grok Build, Hermes, OpenCode, Pi, DeepSeek Harness, and more — see [Supported Runtimes](../runtimes)
- Or a supported Web model runtime (`web_model`, `chatgpt_dots`, `grok_web_model`)
- Or a custom runtime command if you wire MCP manually

The MCP JavaScript code mode (`cccc_code_exec` / `cccc_code_wait`) additionally
requires Node.js on the CCCC host. The standalone Rust build does not invoke a
Python backend.

The ChatGPT Web Model also needs a system Google Chrome or Microsoft Edge browser. On native Linux,
install `Xvfb` so CCCC can keep projected browser windows off the host desktop; `x11vnc` is optional
and enables the VNC viewer instead of the built-in CDP screencast fallback:

```bash
# Debian / Ubuntu
sudo apt install xvfb x11vnc

# Fedora
sudo dnf install xorg-x11-server-Xvfb x11vnc

# Arch Linux
sudo pacman -S xorg-server-xvfb x11vnc
```

Run `cccc doctor` to verify these dependencies. CCCC does not install OS packages automatically.

## Installation

### Upgrading from older versions

CCCC is no longer published to PyPI. If you have a copy of cccc-pair that was
installed with pip or pipx, whatever its version, it receives no further
releases: uninstall it using the method that installed it, then use the website
installer below. For a pipx installation:

```bash
pipx uninstall cccc-pair
```

For a pip installation, use pip in the original Python environment:

```bash
pip uninstall cccc-pair
```

If a command remains, check its path and which installation owns it before
removing any leftover. For example, `command -v cccc` shows the command your
shell would run; a file at a familiar path may belong to a different or newer
installation.

::: warning Version 0.4.x Breaking Changes
Version 0.4.x has a completely different command structure from 0.3.x. The old `init`, `run`, `bridge` commands are replaced with `attach`, `daemon`, `mcp`, etc.
:::

### Website installer (recommended)

macOS or Linux:

```bash
curl -fsSL https://dweb-channel.github.io/4c/install.sh | sh
```

Windows CMD or PowerShell:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; Invoke-RestMethod 'https://dweb-channel.github.io/4c/install.ps1' | Invoke-Expression"
```

The installer downloads a checksum-verified native executable and refuses to
overwrite a command it does not own.

The website installer resolves the latest stable GitHub Release each time it
runs, including when upgrading an existing standalone installation. It does not
select prereleases. To install a specific version, set `CCCC_VERSION` on the
installer process, for example:

```bash
curl -fsSL https://dweb-channel.github.io/4c/install.sh | CCCC_VERSION=0.4.63 sh
```

On Windows, set `$env:CCCC_VERSION` before running the installer. If latest-release
resolution fails, installation stops without falling back to an older version.

### From Source

Source packaging requires Rust 1.91+, Node.js 24 with npm, and Python 3.11+
only for the archive helper. Python is not included in the built product.

```bash
git clone https://github.com/dweb-channel/4c
cd cccc
./scripts/build_package.sh
./target/release/cccc --version
./target/release/cccc
```

Use `cargo run --locked --features standalone -p cccc --bin cccc -- --port 0`
for an iterative debug build. On Windows, run
`powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\build_package.ps1`
and then `.\target\release\cccc.exe`.

## Verify Installation

```bash
cccc status
cccc doctor
```

`status` shows the native product, daemon, groups, agents, and detected agent
runtimes. `doctor` checks the installation, agent runtimes, system
configuration, invoked CCCC executable, PATH resolution, and duplicate `cccc`
commands.

## Next Steps

- [Web UI Quick Start](./web) - Get started with the visual interface
- [CLI Quick Start](./cli) - Get started with the command line
- [Docker Deployment](./docker) - Deploy CCCC in a Docker container
- [SDK Overview](/sdk/) - Integrate CCCC into external apps/services
- [Use Cases](/guide/use-cases) - Learn high-ROI real-world patterns
- [Operations Runbook](/guide/operations) - Run CCCC with operator-grade reliability
- [Positioning](/reference/positioning) - Decide where CCCC should sit in your stack
