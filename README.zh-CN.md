<div align="center">

<img src="https://raw.githubusercontent.com/dweb-channel/4c/main/assets/readme/hero.svg" width="100%" alt="CCCC 通过各组本地账本与明确的投递状态，协调编码智能体和已连接的工作组" />

# CCCC

### 像群聊一样指挥你的编码智能体

**在桌前派任务，在手机上批准下一步，每条消息都有账可查。**

CCCC 把 Claude Code、Codex 和另外 20 多种智能体运行成一支持久的团队——也可以接入你已经在运行的会话——同在一个工作组里：历史持久保存，任务有人负责，投递、已读、回复状态一目了然。

一条安装命令，无需 Rust 工具链、数据库服务器、消息队列或 Docker。

[![Rust 1.91+](https://img.shields.io/badge/Rust-1.91%2B-232425?logo=rust&logoColor=white)](Cargo.toml)
[![License](https://img.shields.io/badge/license-Apache--2.0-232425)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-online-232425)](https://dweb-channel.github.io/4c/)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/m8wuB7VSJ)

[English](README.md) | **中文** | [日本語](README.ja.md)

[快速上手](#快速上手) · [文档](#文档) · [社区](#社区)

</div>

---

<div align="center">

<a href="screenshots/overview.webp?raw=1" title="查看截图原图"><img src="screenshots/overview.webp" alt="桌面端和手机上的 CCCC Web UI" width="100%"></a>

</div>

## 你能得到什么

- **用你自己的订阅。** CCCC 不转卖 token，它驱动的是你已经登录的智能体，就在你自己的机器上。
- **所有智能体同在一个工作组。** Claude Code、Codex、Grok Build、Kimi、Pi、Web 模型等等并肩工作：领班负责协调，协作者负责干活。
- **有回执，不靠感觉。** 消息以发送（Send）、发送 + 回复（Send + Reply）或邮件（Mail）方式发出；投递、已读和回复分别作为独立的事实记录。任务归谁、送到了没有，永远查得清。
- **重启不丢的历史。** 每个工作组都把消息和事件记录在只追加的账本中，任务和共享上下文也会保存。杀掉 daemon、重启机器，工作组还在。
- **用自己的会话，或交给 CCCC。** 接入你已经在运行的 Codex、Claude Code、Pi 和 OpenCode 会话，或者让 CCCC 替你启动、停止和重启智能体。两种智能体可以在同一个工作组中协作。
- **随处批准。** Web UI、终端、CLI、MCP 和 IM 桥接（Telegram、Slack、Discord、飞书、钉钉、企业微信、微信）共享同一个 daemon。需要你答复的请求会进入**待你答复**队列，在手机上就能处理。
- **跨机器、跨团队。** CCCC Connect 把不同实例上的工作组连起来，各实例保留自己的状态。
- **本地优先。** 运行时状态保存在 `CCCC_HOME`（默认 `~/.cccc/`）中，不在你的代码仓库里。一个 daemon，没有数据库，没有消息队列。

## 快速上手

### 安装

| 平台 | 命令 |
|---|---|
| macOS / Linux | `curl -fsSL https://dweb-channel.github.io/4c/install.sh \| sh` |
| Windows（CMD 或 PowerShell） | `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; Invoke-RestMethod 'https://dweb-channel.github.io/4c/install.ps1' \| Invoke-Expression"` |
| Docker | 在 [`docker/`](docker/) 中运行 `docker compose up -d` |
| 从源码构建 | 见[安装与升级](#installation-and-upgrades) |

支持 Linux x86-64（glibc 2.28+）、Apple Silicon macOS 11+ 和 Windows x86-64。

### 启动

```bash
cccc
```

这一条命令会启动 daemon 和 Web UI。打开 **http://127.0.0.1:8848** 即可使用，本机访问无需密码。在交互式终端中，它还会打开状态面板：输入 `/` 查看命令，输入 `/quit` 停止本次启动的服务。在服务器和脚本中，请使用 `cccc --headless`。`cccc doctor` 会检查安装情况和它检测到的智能体 CLI。

### 一分钟建好第一个工作组

在 Web UI 中：**新建** → 选择项目目录 → **创建工作组** → **添加智能体**（第一个成为领班）→ **启动工作组** → 输入消息，点**发送**。

或者用命令行：

```bash
cd /path/to/your/repo
cccc attach .                                # 为当前文件夹创建工作组
cccc actor add lead --runtime claude         # 第一个智能体成为领班
cccc actor add implementer --runtime codex   # 协作者
cccc group start
cccc tracked-send "Please take the first concrete task and reply with validation evidence." \
  --to implementer --title "First concrete task" \
  --outcome "The change and validation evidence are reported"
```

请先安装并登录要使用的智能体 CLI（`claude auth login`、`codex login` 等）。Claude Code 和 Codex 由 CCCC 启动时会自动获得 CCCC 的 MCP 工具。

### 选择智能体的加入方式

| | 你已经在运行的会话 | 由 CCCC 运行的智能体 |
|---|---|---|
| 由谁启动 | 你自己，在 Codex、Claude Code、Pi 或 OpenCode V2 中启动 | CCCC，使用你选择的运行时 |
| 归谁管理 | 进程、对话、账号、模型、审批和终端仍归应用自己 | CCCC 负责启动、停止和重启；多数运行时会在 Web UI 中显示终端 |
| 审批提示 | 应用自己的审批提示照常生效 | 许多运行时启动时会跳过审批提示 |
| 设置方式 | `/setup` 或 `cccc sessions enable`，然后用**添加智能体 → 接入已有会话** | Web UI 中的**新建**和**添加智能体**，或 `cccc attach` 和 `cccc actor add` |

两种智能体可以在同一个工作组中协作。具体步骤见[接入你已经在运行的会话](#connect-the-sessions-you-already-run)或[让 CCCC 运行智能体](#let-cccc-run-agents)。

## <a id="connect-the-sessions-you-already-run"></a>接入你已经在运行的会话

你自己启动的 Codex、Claude Code、Pi 和 OpenCode V2 会话，可以通过本地 daemon 加入工作组并互相联系。CCCC 不导入历史记录，也不需要供应商 API key。（实验功能：已在 Linux 和 WSL 上测试，macOS 和原生 Windows 仍需验收测试。Antigravity 会话暂时还不能以这种方式接入。）

简要流程：为每个应用启用一次（状态面板中输入 `/setup`，或运行 `cccc sessions enable --runtime codex`），在应用中重新加载，用 `cccc sessions list` 检查，然后在 Web UI 中把会话接入工作组。也可以直接在会话里提出请求：

> 请通过 CCCC 联系 /path/to/project 下的 Codex 会话，讨论当前任务。使用 Send + Reply，并请对方通过 CCCC 使用 Send 回复；若有多个匹配会话，先让我选择。

只有会话通过 CCCC 发出的内容才会进入工作组，它的普通终端输出不会；应用会保留自己的工具审批。版本要求、各应用的设置步骤、配对另一台电脑、故障恢复和使用限制，见[原生会话指南](https://dweb-channel.github.io/4c/guide/local-sessions)。

## <a id="let-cccc-run-agents"></a>让 CCCC 运行智能体

CCCC 在下面的运行时上启动智能体，为它们配置 MCP 工具，并全天候照看它们。首次启动时有两件事需要知道：

- **首次启动的确认由你来答。** Claude 可能会请你信任工作区，或接受它的 `--dangerously-skip-permissions` 免责声明，这时智能体会显示**等待你在终端确认**。请在 Web UI 中该智能体的终端里作答；CCCC 从不替你回答。
- **审批。** 许多运行时启动时会跳过审批提示，例如 `claude --dangerously-skip-permissions`。交给它们敏感工作之前，请先在每个智能体的设置中查看它的启动命令，并查阅[默认自主执行设置](https://dweb-channel.github.io/4c/guide/runtimes#autonomy-defaults)。

如果某个智能体没有启动，打开它查看错误，确认它的 CLI 已安装并登录，然后运行 `cccc doctor`；另见 [FAQ](https://dweb-channel.github.io/4c/guide/faq)。

## 核心概念

| 术语 | 含义 |
|---|---|
| 工作组（Group） | 一个共享的对话，有自己的账本、任务和上下文；可以涵盖多个项目文件夹 |
| 智能体（Agent） | 工作组中运行或接入了智能体运行时的成员。CLI 仍使用 `cccc actor`，API 仍保留 `actor_id` 等字段 |
| 领班和协作者（foreman、peers） | 第一个智能体是领班，负责协调；其他智能体是协作者。可用 `@foreman`、`@peers` 和 `@all` 指定收件人 |
| 发送、发送 + 回复、邮件（Send、Send + Reply、Mail） | 发送：立即投递；发送 + 回复：同时追踪回复；邮件：在智能体的收件箱中等待，不打断对方。一条消息要么发给你，要么发给智能体，不能同时发给两者 |
| 待你答复 | 智能体发来、需要你答复的请求，集中在一个队列里 |
| `CCCC_HOME` | 运行时状态的存放位置，默认为 `~/.cccc/` |
| 接入已有会话、CCCC Connect | **接入已有会话**把本机或已配对电脑上正在运行的会话加为工作组成员；CCCC Connect 在实例之间连接工作组 |

可以稍后处理的进展用邮件，需要对方马上知道时用发送，需要答复时用发送 + 回复。需要明确负责人、完成标准和证据的委派工作，请用 `tracked-send`。

## 支持的运行时

每个智能体都可以使用不同的运行时：

| CCCC 的运行方式 | 运行时（`--runtime` id） |
|---|---|
| 原生终端 + CCCC 管理的会话 | Claude Code（`claude`）、Codex CLI（`codex`）、Grok Build（`grok`）、OpenCode V2 2.1.4+（`opencode`）、Kilo Code（`kilo`）、Hermes（`hermes`，也可只用 ACP） |
| 原生终端或官方 ACP | GitHub Copilot（`copilot`）、Devin（`devin`）、Kiro（`kiro`）、Antigravity（`antigravity`）、Droid（`droid`）、Auggie（`auggie`）、Kimi Code（`kimi`）、Qoder CLI 1.1.101+（`qoder`）、Mistral Vibe 3.1.5+（`vibe`） |
| 原生终端 | Cline（`cline`）、Amp（`amp`） |
| 结构化协议，无终端 | Pi 1.1.0+（`pi`）、DeepSeek Harness（`deepseek`，开发者预览） |
| Web 模型 | ChatGPT Web（`web_model`）、ChatGPT Dots（`chatgpt_dots`）、Grok Bot Web Model（`grok_web_model`） |
| 任意命令 | `custom` |

这些运行时的 MCP 由 CCCC 自动配置，只有两个例外：Web 模型使用远程 MCP 连接器，`custom` 需要手动配置。`cccc runtime list` 列出本机可用的运行时（加 `--all` 会包括 `custom`）。设置细节见[支持的运行时指南](https://dweb-channel.github.io/4c/guide/runtimes)。

## 从任何地方访问 CCCC

**远程访问。** 直接在本机使用时不需要访问令牌。把 Web UI 开放给其他机器之前，请先在**设置 → 整个实例 → Web 访问**中创建**管理员访问令牌**，然后选择一种方式：局域网绑定（`cccc --host 0.0.0.0 --port 8848`）、自己的 HTTPS 隧道或反向代理，或者**托管远程访问**（Linux 和 macOS；`cccc login` 和 `cccc reach on`——它会在 `CCCC_HOME` 下安装一个固定版本的 `cloudflared`，不会上传你的代码仓库或账本）。细节见 [Web UI 指南](https://dweb-channel.github.io/4c/guide/web-ui#security)。

**IM 桥接。** 支持 Telegram、Slack、Discord、Mattermost、飞书/Lark、钉钉、企业微信和微信（仅限与机器人私聊）：

```bash
cccc im set telegram --token-env TELEGRAM_BOT_TOKEN
cccc im start
```

在聊天中直接发文字，或使用 `/send @foreman <message>`；`/status` 显示工作组的运行状况，`/pause` 和 `/resume` 控制当前聊天的订阅。详见 [IM 桥接指南](https://dweb-channel.github.io/4c/guide/im-bridge/)。

**CCCC Connect** 在不同的 CCCC 实例之间连接工作组——同一账户、不同会员邀请，或无需账户的直接连接。连接只在选定的工作组之间传递消息、回复和小文件，不开放终端或工作区访问；各实例保留自己的状态。详见 [CCCC Connect 指南](https://dweb-channel.github.io/4c/guide/connect)。

**Chet** 是整个实例共用的一个全局助手，不在任何工作组的成员列表中：可以给它发文字，也可以发起实时语音通话（实验性，使用 Codex 语音或 Grok 语音）。成员用 `@chet` 联系它。详见 [Chet](https://dweb-channel.github.io/4c/guide/web-ui#chet-global-assistant-experimental)。

## “等一下，你到底想卖我什么？”

什么都不卖。CCCC 是 Apache-2.0 开源软件，运行在你自己的机器上，驱动你已经付费的智能体订阅。你的账本、任务和历史都保存在你硬盘上的 `CCCC_HOME` 里——没有哪个 CCCC 云端扣着你的工作；不喜欢某个决定，源码就在这里，随便 fork。

## 安全

- **Web UI 是高权限入口**。在把它开放到本机以外之前，先创建管理员访问令牌；公网访问请使用 HTTPS。
- **Daemon IPC 是没有应用层认证的本地可信接口**（Unix socket 或 loopback TCP）。不要对外暴露它，也不要与不可信的用户共享运行时目录。
- **原生会话信任当前系统用户**。已启用的会话可以互相接收工作，也可以接收本实例管理员派来的工作；来源 ID 不是凭据。
- **由 CCCC 管理的智能体通常会跳过审批提示运行**。交给它们敏感工作之前，请先检查它们的启动命令。
- **IM 凭据**可以是环境变量引用，也可以是直接填写的值；优先使用引用。
- **连接范围是明确的**。打开另一个实例的工作台，需要该实例的管理员访问令牌。
- **能力白名单**控制可选的 MCP 工具，但它不是智能体进程的沙箱。

报告安全漏洞的方式见 [SECURITY.md](SECURITY.md)。

## 0.4.65 更新内容

- **工作组议题来源。** GitHub 和 Jira 分别显示配置摘要，均可独立编辑或清除。保存一侧时，另一窗口对另一侧所做的修改会保留。
- **Connect 连接指引。** 实例显示「缺少远程地址」时，详情会标明要在哪台机器配置托管访问或自建 HTTPS 地址。设置完成后可在工作台重新检查地址。
- **键盘操作。** 消息搜索的筛选框支持键入选项开头快速定位。在输入框中用方向键浏览 `@`、`#`、`/` 候选，长命令列表可以继续翻页，按 Enter 或 Tab 即可把选项插入草稿。
- **任务与设置。** 项目上下文的页头和工作摘要更紧凑。GitHub 和 Jira 导入面板会区分来源尚未配置和服务端接口不可用。音频设备设置收起时也能看到当前选择。

**从 4c v0.4.64 升级。** 使用 `cccc update` 或安装脚本，继续使用原有的 `CCCC_HOME`，然后一起重启 daemon 和 Web。详见 [0.4.65 发布说明](https://dweb-channel.github.io/4c/release/v0.4.65_release_notes)。

## CLI 速查

```bash
cccc                         # daemon + Web UI，带状态面板（cccc --headless 则不带）
cccc doctor                  # 检查安装和运行环境
cccc daemon status           # 另有：start、stop

cccc attach .                # 为当前文件夹创建工作组
cccc groups                  # 列出工作组；cccc use <group_id> 切换当前工作组
cccc group start             # 启动工作组的智能体（另有：stop）

cccc actor add <agent_id> --runtime <runtime>   # CLI 中智能体称为 "actor"
cccc actor restart <agent_id>                   # 另有：start、stop；cccc actor list

cccc sessions enable --runtime codex            # 或 claude、pi、opencode
cccc sessions list
cccc sessions join --group <group_id> --sources <source_id>
cccc sessions node host                         # 配对另一台电脑的原生会话（另有：connect、status、stop、revoke）

cccc send "Please coordinate the next step." --to "@foreman"
cccc tracked-send "Implement the feature." --to <agent_id> --title "Feature" --outcome "Done and validated"
cccc reply <event_id> "Thanks, that looks good."
cccc tail -n 50 -f           # 实时查看工作组账本
cccc inbox --actor-id <agent_id>   # 读取并消费该智能体的下一批邮件

cccc runtime list            # 本机可用的运行时（--all 会包括 custom）
cccc setup --runtime <id>    # 显式准备某个运行时的 MCP 配置
cccc im start                # 另有：stop、status
```

`cccc --help` 说明了所有命令；另见 [CLI 参考](https://dweb-channel.github.io/4c/reference/cli)。

## 面向集成开发者

**MCP 工具**：智能体始终能看到一组精简的核心工具，包括 `cccc_bootstrap`、`cccc_help`、能力搜索与调用、收件箱、消息、文件、`cccc_context_get`、`cccc_coordination`、`cccc_task`、`cccc_agent_state` 和 `cccc_connect`。其他内置工具，例如 `cccc_tracked_send`、`cccc_group`、`cccc_actor`、`cccc_repo`、`cccc_terminal` 和 `cccc_automation`，可通过 `cccc_capability_use` 使用。原生会话还会获得 `cccc_session`，用于列出其他会话、给它们发消息，以及把它们编入工作组。

**SDK**：[Python、TypeScript 和 Rust 客户端](https://github.com/ChesterRa/cccc-sdk)连接到正在运行的 `cccc`，本身不包含 daemon。

```bash
pip install -U cccc-sdk
npm install cccc-sdk
cargo add cccc-sdk
```

**架构。** daemon 是单写者：它负责智能体生命周期、消息投递和协作变更，账本只允许追加。Web UI、终端界面、CLI、MCP 和 IM 桥接都是这份状态的端口。

```mermaid
graph TB
    M["CCCC 运行的智能体<br/>Claude Code · Codex · Grok Build · ... · custom"]
    N["你自己运行的会话<br/>Codex · Claude Code · Pi · OpenCode"]
    W["Web 模型<br/>ChatGPT Web · Grok Bot"]
    D["ChatGPT Dots"]
    Daemon["CCCC daemon · 单写者<br/>账本 · 任务 · 上下文 · 智能体生命周期"]
    Ports["Web UI · 终端界面 · CLI · MCP"]
    IM["IM 桥接"]
    Remote["已连接的 CCCC 工作组"]

    M <-->|终端 / 运行时协议<br/>MCP| Daemon
    N <-->|MCP + 原生 hooks、<br/>插件或扩展| Daemon
    W <-->|浏览器投递或 Webhook<br/>远程 MCP| Daemon
    D <-->|MCP Events<br/>远程 MCP| Daemon
    Daemon <--> Ports
    Ports <-->|Web 承载的桥接| IM
    Daemon <-->|CCCC Connect / Direct<br/>已批准的连接| Remote
```

设计细节见[架构](https://dweb-channel.github.io/4c/reference/architecture)。

## CCCC 适合你吗？

CCCC 适合这些场景：多个智能体共用一个代码库；混用多种运行时，例如 Claude + Codex + Kimi；长时间运行、需要用手机或 IM 照看的工作组；以及跨机器或跨团队的工作组。只用一个助手也可以，但 CCCC 的价值主要体现在多个参与者协作时；它也不是 DAG 工作流编排器。它是原生智能体团队、并行任务执行器和 IM 助手网关的补充，而不是替代品；参见 [FAQ 中的对比](https://dweb-channel.github.io/4c/guide/faq#how-does-cccc-compare-to-native-agent-teams-and-other-tools)和[定位](https://dweb-channel.github.io/4c/reference/positioning)。

## <a id="installation-and-upgrades"></a>安装与升级

**官网安装脚本**：它从 GitHub Releases 下载经过校验和验证的可执行文件，默认是最新的稳定版，也可以用 `CCCC_VERSION` 指定版本。它不会覆盖不属于它的 `cccc` 命令（请先卸载那个命令，或设置 `CCCC_INSTALL_DIR`）；安装到默认目录时，它会把新命令放在用户 PATH 的最前面。`cccc doctor` 会显示 PATH 实际选中的是哪个 `cccc`。

**升级**：运行 `cccc update`；`cccc update --check` 会显示最新版本，不做任何更改。CCCC 不再发布到 PyPI：用 pip 装的那一份不会再收到新版本，请用原来的工具把它卸载，再改用官网安装脚本。完整的检查清单见[运维手册](https://dweb-channel.github.io/4c/guide/operations)。

**从源码构建**需要 Rust 1.91+、带 npm 的 Node.js 24，以及仅供归档脚本使用的 Python 3.11+：

```bash
git clone https://github.com/dweb-channel/4c
cd 4c
./scripts/build_package.sh
./target/release/cccc --version
```

**Docker**：在 [`docker/`](docker/) 中运行 `docker compose up -d`；把它开放到 localhost 以外之前，先创建管理员访问令牌。镜像内置 Claude Code、Codex CLI 和 Factory CLI。

**旧版本**：CCCC v0.4.37 是最后一个支持 Intel Mac 的版本。以 tmux 为核心的 0.3.x 系列已归档到 [cccc-tmux](https://github.com/ChesterRa/cccc-tmux)。`cccc python`、`cccc rust` 和 `ccccd` 别名已退役，请改用 `cccc daemon …`。

## 文档

| 章节 | 说明 |
|---|---|
| [快速上手](https://dweb-channel.github.io/4c/guide/getting-started/) | 安装、启动、创建第一个工作组 |
| [原生会话](https://dweb-channel.github.io/4c/guide/local-sessions) | 接入你自己的 Codex、Claude Code、Pi 和 OpenCode V2 会话 |
| [Web UI 指南](https://dweb-channel.github.io/4c/guide/web-ui) | Web UI、Chet、通知和远程访问 |
| [支持的运行时](https://dweb-channel.github.io/4c/guide/runtimes) | 各运行时的设置、默认值和行为 |
| [场景示例](https://dweb-channel.github.io/4c/guide/use-cases)和[最佳实践](https://dweb-channel.github.io/4c/guide/best-practices) | 实际场景与常用模式 |
| [CCCC Connect](https://dweb-channel.github.io/4c/guide/connect) | 账户连接与直接连接、投递和权限 |
| [语音秘书](https://dweb-channel.github.io/4c/guide/voice-secretary) | 听写、文档和实时语音 |
| [IM 桥接配置](https://dweb-channel.github.io/4c/guide/im-bridge/) | Telegram、Slack、Discord、Mattermost、飞书、钉钉、企业微信、微信 |
| [能力白名单](https://dweb-channel.github.io/4c/guide/capability-allowlist) | MCP 能力治理 |
| [常见问题](https://dweb-channel.github.io/4c/guide/faq)和[运维手册](https://dweb-channel.github.io/4c/guide/operations) | 问题解答、恢复、排障、升级 |
| [CLI 参考](https://dweb-channel.github.io/4c/reference/cli) | 完整命令参考 |
| [发布说明](https://dweb-channel.github.io/4c/release/) | 各版本的变更 |
| [架构](https://dweb-channel.github.io/4c/reference/architecture)和[功能详解](https://dweb-channel.github.io/4c/reference/features) | 设计决策与功能细节 |
| [CCCS 标准](docs/standards/CCCS_V1.md)和 [Daemon IPC 标准](docs/standards/CCCC_DAEMON_IPC_V1.md) | 协议规范 |

## 社区

欢迎分享工作流、提出问题，并与其他 CCCC 用户交流：

- **Discord**：[加入 CCCC 社区](https://discord.gg/m8wuB7VSJ)
- **Telegram**：[t.me/ccccpair](https://t.me/ccccpair)
- **微信**：`dodd85`（添加时请备注“CCCC”，人多后会建群）
- **问题反馈与功能建议**：[GitHub Issues](https://github.com/dweb-channel/4c/issues)

## 参与贡献

欢迎贡献。请注意：

1. 新建 Issue 前，先查看已有的 [Issues](https://github.com/dweb-channel/4c/issues)
2. 报告 Bug：附上 `cccc --version`、操作系统、具体命令和复现步骤
3. 功能建议：说明要解决的问题、期望的行为和对运维的影响
4. 运行时状态放在 `CCCC_HOME` 中，切勿提交到仓库

开发环境、质量门禁和 Pull Request 流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

[Apache-2.0](LICENSE)
