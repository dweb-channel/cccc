<div align="center">

<img src="https://raw.githubusercontent.com/dweb-channel/4c/main/assets/readme/hero.svg" width="100%" alt="CCCC coordinates coding agents and connected Groups with local ledgers and explicit delivery status" />

# CCCC

### Coordinate your coding agents like a group chat

**Start a task at your desk. Approve the next step from your phone. Every message on the record.**

CCCC runs Claude Code, Codex and 20+ other agents as one persistent team — or connects the sessions you already run — in a Group with a durable history, tracked tasks, and explicit Delivered / Read / Replied status.

One install command. No Rust toolchain, database server, message broker or Docker required.

[![Rust 1.91+](https://img.shields.io/badge/Rust-1.91%2B-232425?logo=rust&logoColor=white)](Cargo.toml)
[![License](https://img.shields.io/badge/license-Apache--2.0-232425)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-online-232425)](https://dweb-channel.github.io/4c/)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/m8wuB7VSJ)

**English** | [中文](README.zh-CN.md) | [日本語](README.ja.md)

[Quick start](#quick-start) · [Documentation](#documentation) · [Community](#community)

</div>

---

<div align="center">

<a href="screenshots/overview.webp?raw=1" title="View screenshot at full size"><img src="screenshots/overview.webp" alt="CCCC Web UI on desktop and on a phone" width="100%"></a>

</div>

## What you get

- **Your subscriptions.** CCCC does not resell tokens. It drives the agents you are already signed in to, on your machine.
- **Every agent in one Group.** Claude Code, Codex, Grok Build, Kimi, Pi, web models and more, side by side. A foreman coordinates; peers do the work.
- **Receipts, not vibes.** Messages go out as Send, Send + Reply or Mail, and delivery, read and reply are recorded as separate facts. You always know who owns a task and whether it landed.
- **A history that survives restarts.** Each Group keeps an append-only ledger of messages and events, plus tasks and shared context. Kill the daemon, reboot the machine — the Group is still there.
- **Your sessions or CCCC's.** Connect the Codex, Claude Code, Pi and OpenCode sessions you already run, or let CCCC start, stop and restart agents for you. Both kinds work in the same Group.
- **Approve from anywhere.** Web UI, terminal, CLI, MCP and IM bridges (Telegram, Slack, Discord, Feishu, DingTalk, WeCom, Weixin) share one daemon. Agents that need you land in a **Waiting for you** queue you can answer from your phone.
- **Across machines and teams.** CCCC Connect links Groups on different instances; each instance keeps its own state.
- **Local-first.** Runtime state stays in `CCCC_HOME` (default `~/.cccc/`), outside your repository. One daemon, no database, no broker.

## Quick start

### Install

| Platform | Command |
|---|---|
| macOS / Linux | `curl -fsSL https://dweb-channel.github.io/4c/install.sh \| sh` |
| Windows (CMD or PowerShell) | `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; Invoke-RestMethod 'https://dweb-channel.github.io/4c/install.ps1' \| Invoke-Expression"` |
| Docker | `docker compose up -d` in [`docker/`](docker/) |
| From source | See [Installation and upgrades](#installation-and-upgrades) |

Runs on Linux x86-64 (glibc 2.28+), Apple Silicon macOS 11+ and Windows x86-64.

### Launch

```bash
cccc
```

That starts the daemon and the Web UI. Open **http://127.0.0.1:8848** — local use needs no password. In an interactive terminal you also get a status panel (`/` for commands, `/quit` to stop what this launch started). On servers and in scripts, use `cccc --headless`. `cccc doctor` checks the installation and the agent CLIs it detects.

### Your first Group, in a minute

In the Web UI: **New** → pick a project directory → **Create Group** → **Add an agent** (the first becomes the foreman) → **Start Group** → write a message and **Send**.

Or from the command line:

```bash
cd /path/to/your/repo
cccc attach .                                # create a Group for this folder
cccc actor add lead --runtime claude         # the first agent becomes the foreman
cccc actor add implementer --runtime codex   # a peer
cccc group start
cccc tracked-send "Please take the first concrete task and reply with validation evidence." \
  --to implementer --title "First concrete task" \
  --outcome "The change and validation evidence are reported"
```

Install and sign in to the agent CLIs you want first (`claude auth login`, `codex login`, …). Claude Code and Codex receive CCCC's MCP tools automatically when CCCC starts them.

### Choose how agents join

| | Sessions you already run | Agents CCCC runs |
|---|---|---|
| Who starts it | You, in Codex, Claude Code, Pi or OpenCode V2 | CCCC, with the runtime you choose |
| Who owns it | The app keeps its process, conversation, account, model, approvals and terminal | CCCC starts, stops and restarts it; most runtimes show their terminal in the Web UI |
| Approval prompts | The app's own prompts still apply | Many runtimes start with them bypassed |
| Set up with | `/setup` or `cccc sessions enable`, then **Add Agent → Add existing sessions** | **New** and **Add an agent** in the Web UI, or `cccc attach` and `cccc actor add` |

Both kinds can work in the same Group. Details: [Connect the sessions you already run](#connect-the-sessions-you-already-run) and [Let CCCC run agents](#let-cccc-run-agents).

## Connect the sessions you already run

Codex, Claude Code, Pi and OpenCode V2 sessions you started yourself can join Groups and message each other through the local daemon. CCCC imports no history and needs no provider API key. (Experimental: tested on Linux and WSL; macOS and native Windows still need acceptance testing. Antigravity sessions cannot connect this way yet.)

The short version: enable each app once (`/setup` in the status panel, or `cccc sessions enable --runtime codex`), reload it in the app, check with `cccc sessions list`, then add the sessions to a Group from the Web UI. You can also ask from inside a session:

> Use CCCC to contact the Codex session in /path/to/project about the current task. Use Send + Reply and ask it to reply through CCCC using Send. If several sessions match, ask me to choose.

Only what a session sends through CCCC reaches the Group — not its ordinary terminal output — and the app keeps its own tool approvals. Requirements, per-app steps, pairing another computer, recovery and limits are in the [native sessions guide](https://dweb-channel.github.io/4c/guide/local-sessions).

## Let CCCC run agents

CCCC starts agents on the runtimes below, gives them MCP tools, and supervises them around the clock. Two things to know on first launch:

- **First-run prompts are yours to answer.** Claude may ask you to trust the workspace or accept its `--dangerously-skip-permissions` disclaimer; the agent shows **Awaiting your confirmation in the terminal**. Answer in its Web UI terminal — CCCC never answers for you.
- **Approvals.** Many runtimes start with approval prompts bypassed, for example `claude --dangerously-skip-permissions`. Review each agent's command in its settings and the [autonomy defaults](https://dweb-channel.github.io/4c/guide/runtimes#autonomy-defaults) before giving it sensitive work.

If an agent does not start, open it to read the error, check that its CLI is installed and signed in, and run `cccc doctor`; see also the [FAQ](https://dweb-channel.github.io/4c/guide/faq).

## Key ideas

| Term | Meaning |
|---|---|
| Group | A shared conversation with its own ledger, tasks and context; it can span several project folders |
| Agent | A Group member that runs or is connected to an agent runtime. The CLI keeps `cccc actor`, and APIs keep fields such as `actor_id` |
| Foreman and peers | The first agent is the foreman, who coordinates; the others are peers. `@foreman`, `@peers` and `@all` address them |
| Send, Send + Reply, Mail | Send delivers now; Send + Reply also tracks a reply; Mail waits in an agent's Inbox without interrupting. A message goes to you or to agents, not both |
| Waiting for you | Requests from agents that need your answer, in one queue |
| `CCCC_HOME` | Where runtime state lives, `~/.cccc/` by default |
| Add existing sessions, CCCC Connect | **Add existing sessions** makes running sessions, on this machine or a paired one, members of a Group; CCCC Connect links Groups across instances |

Use Mail for updates that can wait, Send when the recipient should know now, and Send + Reply when you need an answer. Use `tracked-send` for delegated work that needs an owner, an outcome and evidence.

## Supported runtimes

Each agent can use a different runtime:

| How CCCC runs it | Runtimes (`--runtime` id) |
|---|---|
| Native terminal plus a CCCC-managed session | Claude Code (`claude`), Codex CLI (`codex`), Grok Build (`grok`), OpenCode V2 2.1.4+ (`opencode`), Kilo Code (`kilo`), Hermes (`hermes`, or ACP only) |
| Native terminal or official ACP | GitHub Copilot (`copilot`), Devin (`devin`), Kiro (`kiro`), Antigravity (`antigravity`), Droid (`droid`), Auggie (`auggie`), Kimi Code (`kimi`), Qoder CLI 1.1.101+ (`qoder`), Mistral Vibe 3.1.5+ (`vibe`) |
| Native terminal | Cline (`cline`), Amp (`amp`) |
| Structured, no terminal | Pi 1.1.0+ (`pi`), DeepSeek Harness (`deepseek`, developer preview) |
| Web models | ChatGPT Web (`web_model`), ChatGPT Dots (`chatgpt_dots`), Grok Bot Web Model (`grok_web_model`) |
| Any command | `custom` |

CCCC sets up MCP for these runtimes itself, with two exceptions: the Web models use a remote MCP connector, and `custom` is configured by hand. `cccc runtime list` shows which runtimes are available here (`--all` adds `custom`). Setup details: [Supported Runtimes guide](https://dweb-channel.github.io/4c/guide/runtimes).

## Reach CCCC from anywhere

**Remote access.** Direct local use needs no Access Token. Before opening the Web UI to other machines, create an **Admin Access Token** in **Settings → This instance → Web Access**, then choose: LAN binding (`cccc --host 0.0.0.0 --port 8848`), your own HTTPS tunnel or reverse proxy, or **Managed Remote Access** (Linux and macOS; `cccc login` and `cccc reach on` — it installs a pinned `cloudflared` under `CCCC_HOME` and uploads neither your repository nor your ledger). Details in the [Web UI guide](https://dweb-channel.github.io/4c/guide/web-ui#security).

**IM bridges.** Telegram, Slack, Discord, Mattermost, Feishu/Lark, DingTalk, WeCom and Weixin (direct bot chats only):

```bash
cccc im set telegram --token-env TELEGRAM_BOT_TOKEN
cccc im start
```

In the chat, write plain text or `/send @foreman <message>`; `/status` shows Group health, `/pause` and `/resume` control that chat's subscription. See the [IM bridge guide](https://dweb-channel.github.io/4c/guide/im-bridge/).

**CCCC Connect** links Groups across instances — same account, different members by invitation, or direct with no account. Connections carry messages, replies and small files between the selected Groups, not terminals or workspace access, and each instance keeps its own state. See the [CCCC Connect guide](https://dweb-channel.github.io/4c/guide/connect).

**Chet**, a global assistant for the whole instance, sits outside every Group: type to it, or start a live voice call (experimental, via Codex Voice or Grok Voice). Members reach it with `@chet`. See [Chet](https://dweb-channel.github.io/4c/guide/web-ui#chet-global-assistant-experimental).

## "Wait, what are you selling me?"

Nothing. CCCC is Apache-2.0 open source, runs on your machine, and drives the agent subscriptions you already pay for. Your ledger, tasks and history stay in `CCCC_HOME` on your disk — there is no CCCC cloud holding your work hostage, and if you don't like a decision, the source is right here to fork.

## Security

- **The Web UI is high-privilege.** Create an Admin Access Token before any non-local exposure, and use HTTPS for public access.
- **Daemon IPC is a trusted local interface without application authentication** (a Unix socket or loopback TCP). Do not expose it or share the runtime home with untrusted users.
- **Native sessions trust this OS user.** Enabled sessions can receive work from each other and from this instance's administrator; source IDs are not credentials.
- **Managed agents often run with approval prompts bypassed.** Review their commands before giving them sensitive work.
- **IM credentials** can be environment-variable references or literal values; prefer references.
- **Connection scope is explicit.** Opening another instance's workspace needs that instance's administrator Access Token.
- **Capability allowlists** control optional MCP tools. They are not a sandbox for agent processes.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## What's new in 0.4.65

- **Group issue sources.** GitHub and Jira each show a configuration summary and can be edited or cleared independently. Saving one side keeps changes another window made to the other side.
- **Connect guidance.** When an instance shows "missing remote address", the details say which machine needs hosted access or a self-hosted HTTPS address configured. After setup, the address can be re-checked from the workspace.
- **Keyboard operation.** Message-search filter boxes support type-ahead. In the composer, arrow keys browse `@`, `#` and `/` candidates, long command lists page further, and Enter or Tab inserts the choice into the draft.
- **Tasks and settings.** Project-context headers and work summaries are more compact. The GitHub and Jira import panels distinguish "source not configured" from "server endpoint unavailable". Audio-device settings show the current selection even when collapsed.

**Upgrading from 4c v0.4.64.** Update with `cccc update` or the installer, keep using your existing `CCCC_HOME`, then restart the daemon and Web together. Details: [0.4.65 release notes](https://dweb-channel.github.io/4c/release/v0.4.65_release_notes).

## CLI cheat sheet

```bash
cccc                         # daemon + Web UI with the status panel (cccc --headless: without it)
cccc doctor                  # installation and environment checks
cccc daemon status           # also: start, stop

cccc attach .                # create a Group for this folder
cccc groups                  # list Groups; cccc use <group_id> makes one active
cccc group start             # start the Group's agents (also: stop)

cccc actor add <agent_id> --runtime <runtime>   # agents are "actor" in the CLI
cccc actor restart <agent_id>                   # also: start, stop; cccc actor list

cccc sessions enable --runtime codex            # or claude, pi, opencode
cccc sessions list
cccc sessions join --group <group_id> --sources <source_id>
cccc sessions node host                         # pair another computer's native sessions

cccc send "Please coordinate the next step." --to "@foreman"
cccc tracked-send "Implement the feature." --to <agent_id> --title "Feature" --outcome "Done and validated"
cccc reply <event_id> "Thanks, that looks good."
cccc tail -n 50 -f           # follow the Group's ledger
cccc inbox --actor-id <agent_id>   # read and consume an agent's next Mail batch

cccc runtime list            # runtimes available here (--all adds custom)
cccc setup --runtime <id>    # prepare a runtime's MCP setup explicitly
cccc im start                # also: stop, status
```

`cccc --help` describes every command; see also the [CLI reference](https://dweb-channel.github.io/4c/reference/cli).

## For integrators

**MCP tools.** Agents always see a compact core: `cccc_bootstrap`, `cccc_help`, capability search and use, Inbox, messaging, files, `cccc_context_get`, `cccc_coordination`, `cccc_task`, `cccc_agent_state` and `cccc_connect`. Other built-in tools, such as `cccc_tracked_send`, `cccc_group`, `cccc_actor`, `cccc_repo`, `cccc_terminal` and `cccc_automation`, are available through `cccc_capability_use`. Native sessions also get `cccc_session` to list, message and group other sessions.

**SDK.** The [Python, TypeScript and Rust clients](https://github.com/ChesterRa/cccc-sdk) connect to a running `cccc`; they contain no daemon.

```bash
pip install -U cccc-sdk
npm install cccc-sdk
cargo add cccc-sdk
```

**Architecture.** The daemon is the single writer: it owns agent lifecycle, delivery and collaboration changes, and the ledger is append-only. The Web UI, terminal interface, CLI, MCP and IM bridges are ports onto that state.

```mermaid
graph TB
    M["Agents CCCC runs<br/>Claude Code · Codex · Grok Build · ... · custom"]
    N["Sessions you run<br/>Codex · Claude Code · Pi · OpenCode"]
    W["Web models<br/>ChatGPT Web · Grok Bot"]
    D["ChatGPT Dots"]
    Daemon["CCCC daemon · single writer<br/>ledger · tasks · context · agent lifecycle"]
    Ports["Web UI · terminal interface · CLI · MCP"]
    IM["IM bridges"]
    Remote["Connected CCCC Groups"]

    M <-->|Terminal / runtime protocols<br/>MCP| Daemon
    N <-->|MCP + native hooks,<br/>plugin or extension| Daemon
    W <-->|Browser delivery or Webhook<br/>Remote MCP| Daemon
    D <-->|MCP Events<br/>Remote MCP| Daemon
    Daemon <--> Ports
    Ports <-->|Web-hosted bridges| IM
    Daemon <-->|CCCC Connect / Direct<br/>approved connections| Remote
```

See [Architecture](https://dweb-channel.github.io/4c/reference/architecture) for the design in detail.

## Is CCCC a fit?

CCCC fits several agents sharing a codebase, mixed runtimes such as Claude + Codex + Kimi, long-running Groups supervised from a phone or IM, and Groups that span machines or teams. It works for a single helper, but most of its value comes with several participants, and it is not a DAG workflow orchestrator. It complements native agent teams, parallel task runners and IM assistant gateways rather than replacing them; see the [FAQ comparison](https://dweb-channel.github.io/4c/guide/faq#how-does-cccc-compare-to-native-agent-teams-and-other-tools) and [Positioning](https://dweb-channel.github.io/4c/reference/positioning).

## Installation and upgrades

**Website installer.** It downloads a checksum-verified executable from GitHub Releases (latest stable, or the one named in `CCCC_VERSION`), refuses to overwrite a `cccc` command it does not own, and puts the new command first in your user PATH. `cccc doctor` shows which `cccc` your PATH selects.

**Upgrade** with `cccc update`; `cccc update --check` shows the latest release without changing anything. CCCC is no longer published to PyPI: remove a pip-installed copy with the tool that installed it and use the website installer. The [Operations Runbook](https://dweb-channel.github.io/4c/guide/operations) has a full checklist.

**From source**, with Rust 1.91+, Node.js 24 with npm, and Python 3.11+ for the archive helper only:

```bash
git clone https://github.com/dweb-channel/4c
cd 4c
./scripts/build_package.sh
./target/release/cccc --version
```

**Docker.** `docker compose up -d` in [`docker/`](docker/), then create an Admin Access Token before exposing it beyond localhost. The image includes Claude Code, Codex CLI and Factory CLI.

**Older versions.** CCCC v0.4.37 is the last release for Intel Macs. The tmux-first 0.3.x line is archived at [cccc-tmux](https://github.com/ChesterRa/cccc-tmux). `cccc python`, `cccc rust` and the `ccccd` alias are retired; use `cccc daemon …`.

## Documentation

| Section | Description |
|---|---|
| [Getting Started](https://dweb-channel.github.io/4c/guide/getting-started/) | Install, launch, create your first Group |
| [Native sessions](https://dweb-channel.github.io/4c/guide/local-sessions) | Connect your own Codex, Claude Code, Pi and OpenCode V2 sessions |
| [Web UI Guide](https://dweb-channel.github.io/4c/guide/web-ui) | The Web UI, Chet, notifications and remote access |
| [Supported Runtimes](https://dweb-channel.github.io/4c/guide/runtimes) | Setup, defaults and behavior of each runtime |
| [Use Cases](https://dweb-channel.github.io/4c/guide/use-cases) and [Best Practices](https://dweb-channel.github.io/4c/guide/best-practices) | Practical scenarios and patterns |
| [CCCC Connect](https://dweb-channel.github.io/4c/guide/connect) | Account and Direct connections, delivery and permissions |
| [Voice Secretary](https://dweb-channel.github.io/4c/guide/voice-secretary) | Dictation, documents and live voice |
| [IM Bridge Setup](https://dweb-channel.github.io/4c/guide/im-bridge/) | Telegram, Slack, Discord, Mattermost, Feishu, DingTalk, WeCom, Weixin |
| [Capability Allowlist](https://dweb-channel.github.io/4c/guide/capability-allowlist) | MCP capability governance |
| [FAQ](https://dweb-channel.github.io/4c/guide/faq) and [Operations Runbook](https://dweb-channel.github.io/4c/guide/operations) | Questions, recovery, troubleshooting, upgrades |
| [CLI Reference](https://dweb-channel.github.io/4c/reference/cli) | Complete command reference |
| [Release notes](https://dweb-channel.github.io/4c/release/) | Changes in each release |
| [Architecture](https://dweb-channel.github.io/4c/reference/architecture) and [Features](https://dweb-channel.github.io/4c/reference/features) | Design decisions and features in detail |
| [CCCS Standard](docs/standards/CCCS_V1.md) and [Daemon IPC Standard](docs/standards/CCCC_DAEMON_IPC_V1.md) | Protocol specifications |

## Community

Share workflows, ask questions, and connect with other CCCC users:

- **Discord:** [Join the CCCC server](https://discord.gg/m8wuB7VSJ)
- **Telegram:** [t.me/ccccpair](https://t.me/ccccpair)
- **Bug reports and feature requests:** [GitHub Issues](https://github.com/dweb-channel/4c/issues)

## Contributing

Contributions are welcome. Please:

1. Check existing [Issues](https://github.com/dweb-channel/4c/issues) before opening a new one
2. For bugs: include `cccc --version`, OS, exact commands, and reproduction steps
3. For features: describe the problem, proposed behavior, and operational impact
4. Keep runtime state in `CCCC_HOME` — never commit it to the repo

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, quality gates, and the pull request process.

## License

[Apache-2.0](LICENSE)
