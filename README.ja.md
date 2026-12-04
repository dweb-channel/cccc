<div align="center">

<img src="https://raw.githubusercontent.com/dweb-channel/4c/main/assets/readme/hero.svg" width="100%" alt="CCCC は各グループのローカル台帳と明確な配信状態を使い、エージェントと接続先グループの協調を支えます" />

# CCCC

### コーディングエージェントをグループチャットのように指揮する

**机でタスクを出し、スマートフォンで次のステップを承認する。すべてのメッセージに記録が残ります。**

CCCC は、Claude Code、Codex とほか 20 以上のエージェントを、ひとつの永続的なチームとして動かします。自分で動かしているセッションをつなぐこともできます。履歴は永続的に保存され、タスクには担当者が付き、配信・既読・返信の状態がはっきり分かります。

インストールはコマンドひとつ。Rust ツールチェーン、データベースサーバー、メッセージブローカー、Docker は不要です。

[![Rust 1.91+](https://img.shields.io/badge/Rust-1.91%2B-232425?logo=rust&logoColor=white)](Cargo.toml)
[![License](https://img.shields.io/badge/license-Apache--2.0-232425)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-online-232425)](https://dweb-channel.github.io/4c/)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/m8wuB7VSJ)

[English](README.md) | [中文](README.zh-CN.md) | **日本語**

[クイックスタート](#クイックスタート) · [ドキュメント](#ドキュメント) · [コミュニティ](#コミュニティ)

</div>

---

<div align="center">

<a href="screenshots/overview.webp?raw=1" title="画像を原寸で表示"><img src="screenshots/overview.webp" alt="デスクトップとスマートフォンの CCCC Web UI" width="100%"></a>

</div>

## 何が手に入るか

- **自分のサブスクリプションで。** CCCC はトークンを転売しません。あなたがすでにログインしているエージェントを、あなたのマシンで動かします。
- **すべてのエージェントがひとつのグループに。** Claude Code、Codex、Grok Build、Kimi、Pi、Web モデルなどが並んで働きます。フォアマンが取りまとめ、ピアが作業します。
- **雰囲気ではなく、受領確認。** メッセージは Send、Send + Reply、Mail のいずれかで送り、配信・既読・返信はそれぞれ別の事実として記録します。誰がどのタスクを持ち、届いたかどうかがいつでも分かります。
- **再起動しても残る履歴。** 各グループは、メッセージとイベントを追記専用の台帳に記録し、タスクと共有コンテキストも保存します。daemon を落としても、マシンを再起動しても、グループは残ります。
- **自分のセッションも、CCCC のエージェントも。** 自分で動かしている Codex、Claude Code、Pi、OpenCode のセッションをつなぐことも、CCCC にエージェントの起動・停止・再起動を任せることもできます。どちらの種類も、同じグループで一緒に作業できます。
- **どこからでも承認。** Web UI、ターミナル、CLI、MCP、IM ブリッジ（Telegram、Slack、Discord、Feishu、DingTalk、WeCom、Weixin）は、ひとつの daemon を共有します。あなたの回答が必要な依頼は **あなたの回答待ち** のキューに入り、スマートフォンから答えられます。
- **マシンやチームをまたいで。** CCCC Connect は異なるインスタンスのグループをつなぎます。状態はそれぞれのインスタンスが持ちます。
- **ローカルファースト。** ランタイムの状態は、リポジトリの外の `CCCC_HOME`（既定は `~/.cccc/`）に置かれます。daemon はひとつ、データベースもブローカーもありません。

## クイックスタート

### インストール

| プラットフォーム | コマンド |
|---|---|
| macOS / Linux | `curl -fsSL https://dweb-channel.github.io/4c/install.sh \| sh` |
| Windows（CMD または PowerShell） | `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; Invoke-RestMethod 'https://dweb-channel.github.io/4c/install.ps1' \| Invoke-Expression"` |
| Docker | [`docker/`](docker/) で `docker compose up -d` |
| ソースから | [インストールとアップグレード](#installation-and-upgrades)をご覧ください |

Linux x86-64（glibc 2.28 以降）、Apple Silicon の macOS 11 以降、Windows x86-64 で動きます。

### 起動

```bash
cccc
```

これで daemon と Web UI が起動します。**http://127.0.0.1:8848** を開いてください。ローカルで使う場合、パスワードは不要です。対話的なターミナルではステータスパネルも開きます（`/` でコマンド、`/quit` でこの起動で開始したものを停止）。サーバーやスクリプトでは `cccc --headless` を使ってください。`cccc doctor` は、インストールと、検出したエージェント CLI を確認します。

### 最初のグループを 1 分で

Web UI では：**新規** → プロジェクトディレクトリを選ぶ → **グループの作成** → **エージェントを追加**（最初のエージェントがフォアマンになります）→ **グループを起動** → メッセージを入力して **送信**。

コマンドラインでは：

```bash
cd /path/to/your/repo
cccc attach .                                # このフォルダーのグループを作成
cccc actor add lead --runtime claude         # 最初のエージェントがフォアマンになる
cccc actor add implementer --runtime codex   # ピア
cccc group start
cccc tracked-send "Please take the first concrete task and reply with validation evidence." \
  --to implementer --title "First concrete task" \
  --outcome "The change and validation evidence are reported"
```

先に、使いたいエージェント CLI をインストールしてログインしておいてください（`claude auth login`、`codex login` など）。Claude Code と Codex は、CCCC が起動するときに CCCC の MCP ツールを自動で受け取ります。

### エージェントの参加方法を選ぶ

| | 自分で動かしているセッション | CCCC が動かすエージェント |
|---|---|---|
| 誰が起動するか | あなた（Codex、Claude Code、Pi、OpenCode V2 で） | CCCC（選んだランタイムで） |
| 誰が管理するか | アプリがプロセス、会話、アカウント、モデル、承認、ターミナルを持ち続けます | CCCC が起動、停止、再起動します。大半のランタイムは Web UI にターミナルを表示します |
| 承認プロンプト | アプリ自身のプロンプトがそのまま使われます | 多くのランタイムは承認プロンプトを省略して起動します |
| 設定方法 | `/setup` または `cccc sessions enable` のあと、**エージェントを追加 → 既存のセッションを追加** | Web UI の **新規** と **エージェントを追加**、または `cccc attach` と `cccc actor add` |

どちらの種類も、同じグループで一緒に作業できます。手順は[自分で動かしているセッションをつなぐ](#connect-the-sessions-you-already-run)または[CCCC でエージェントを動かす](#let-cccc-run-agents)をご覧ください。

## <a name="connect-the-sessions-you-already-run"></a>自分で動かしているセッションをつなぐ

自分で起動した Codex、Claude Code、Pi、OpenCode V2 のセッションは、ローカルの daemon を通じてグループに参加し、互いに連絡できます。CCCC は履歴を取り込まず、プロバイダーの API キーも必要ありません。（実験的です。Linux と WSL で検証済みですが、macOS とネイティブ Windows の受け入れテストはまだです。Antigravity のセッションは、まだこの方法では接続できません。）

大まかな流れ：アプリごとに一度だけ有効にし（ステータスパネルで `/setup`、または `cccc sessions enable --runtime codex`）、アプリ側で読み込み直し、`cccc sessions list` で確認して、Web UI からグループに追加します。セッションの中から頼むこともできます：

> CCCC を使い、/path/to/project の Codex セッションに現在のタスクについて連絡してください。Send + Reply で送り、CCCC の Send で返信するよう依頼してください。複数該当する場合は、どのセッションか私に確認してください。

グループに届くのは、セッションが CCCC を通じて送った内容だけで、通常のターミナル出力は届きません。ツールの承認はアプリ側に残ります。必要な環境、アプリごとの手順、別マシンのペアリング、復旧、制限は[ネイティブセッションのガイド](https://dweb-channel.github.io/4c/guide/local-sessions)をご覧ください。

## <a name="let-cccc-run-agents"></a>CCCC でエージェントを動かす

CCCC は、下のランタイムでエージェントを起動し、MCP ツールを渡して、24 時間見守ります。初回起動時に知っておくことは 2 つです：

- **初回の確認には、あなたが答えます。** Claude がワークスペースの信頼や、`--dangerously-skip-permissions` の免責事項への同意を求めることがあります。このとき、エージェントには **ターミナルでの確認を待っています** と表示されます。Web UI でそのエージェントのターミナルを開いて答えてください。CCCC が代わりに答えることはありません。
- **承認。** 多くのランタイムは、`claude --dangerously-skip-permissions` のように承認プロンプトを省略して起動します。機密性の高い作業を任せる前に、各エージェントの設定でコマンドを確認し、[自律実行の既定値](https://dweb-channel.github.io/4c/guide/runtimes#autonomy-defaults)にも目を通してください。

エージェントが起動しない場合は、そのエージェントを開いてエラーを読み、CLI がインストール済みでログインしているかを確かめて、`cccc doctor` を実行してください。[FAQ](https://dweb-channel.github.io/4c/guide/faq) も参照してください。

## 主な概念

| 用語 | 意味 |
|---|---|
| グループ | 専用の台帳、タスク、コンテキストを持つ共有の会話。複数のプロジェクトフォルダーにまたがることもできます |
| エージェント | エージェントランタイムで動く、またはそれに接続されたグループのメンバー。CLI では `cccc actor`、API では `actor_id` などのフィールド名のままです |
| フォアマンとピア | 最初のエージェントがフォアマンで、全体を取りまとめます。ほかはピアです。`@foreman`、`@peers`、`@all` で宛先に指定します |
| Send（送信）、Send + Reply（送信 + 返信）、Mail（メール） | Send はすぐに届けます。Send + Reply は返信も追跡します。Mail は作業を中断させずに、エージェントの受信箱で待ちます。1 件のメッセージの宛先は、あなたかエージェントのどちらか一方です |
| あなたの回答待ち | あなたの回答が必要な、エージェントからの依頼。ひとつのキューにまとまります |
| `CCCC_HOME` | ランタイムの状態を置く場所。既定は `~/.cccc/` |
| 既存のセッションを追加、CCCC Connect | **既存のセッションを追加** は、このマシンまたはペアリング済みのマシンで動いているセッションをグループのメンバーにします。CCCC Connect はインスタンス間でグループをつなぎます |

後でよい連絡には Mail、相手にすぐ知らせたいときは Send、回答が必要なときは Send + Reply を使います。担当者、期待する結果、証拠が必要な委任作業には `tracked-send` を使います。

## 対応ランタイム

エージェントごとに別のランタイムを使えます：

| CCCC での動かし方 | ランタイム（`--runtime` の ID） |
|---|---|
| ネイティブ端末 + CCCC が管理するセッション | Claude Code（`claude`）、Codex CLI（`codex`）、Grok Build（`grok`）、OpenCode V2 2.1.4 以降（`opencode`）、Kilo Code（`kilo`）、Hermes（`hermes`、ACP のみも可） |
| ネイティブ端末または公式 ACP | GitHub Copilot（`copilot`）、Devin（`devin`）、Kiro（`kiro`）、Antigravity（`antigravity`）、Droid（`droid`）、Auggie（`auggie`）、Kimi Code（`kimi`）、Qoder CLI 1.1.101 以降（`qoder`）、Mistral Vibe 3.1.5 以降（`vibe`） |
| ネイティブ端末 | Cline（`cline`）、Amp（`amp`） |
| 構造化された接続（端末なし） | Pi 1.1.0 以降（`pi`）、DeepSeek Harness（`deepseek`、開発者プレビュー） |
| Web モデル | ChatGPT Web（`web_model`）、ChatGPT Dots（`chatgpt_dots`）、Grok Bot Web Model（`grok_web_model`） |
| 任意のコマンド | `custom` |

これらのランタイムの MCP は CCCC が自動で設定します。例外は 2 つです。Web モデルはリモート MCP コネクターを使い、`custom` は手動で設定します。`cccc runtime list` で、この環境で使えるランタイムを確認できます（`--all` で `custom` も表示）。設定の詳細は[対応ランタイムのガイド](https://dweb-channel.github.io/4c/guide/runtimes)をご覧ください。

## どこからでも CCCC を使う

**リモートアクセス。** ローカルで直接使う場合、アクセストークンは不要です。Web UI をほかのマシンに公開する前に、**設定 → このインスタンス → Web アクセス** で **管理者アクセストークン** を作成し、方法を選んでください：LAN へのバインド（`cccc --host 0.0.0.0 --port 8848`）、自分の HTTPS トンネルやリバースプロキシ、または **管理されたリモートアクセス**（Linux と macOS。`cccc login` と `cccc reach on` — バージョンを固定した `cloudflared` を `CCCC_HOME` にインストールし、リポジトリも台帳もアップロードしません）。詳細は [Web UI ガイド](https://dweb-channel.github.io/4c/guide/web-ui#security)をご覧ください。

**IM ブリッジ。** Telegram、Slack、Discord、Mattermost、Feishu/Lark、DingTalk、WeCom、Weixin（ボットとの 1 対 1 のチャットのみ）に対応しています：

```bash
cccc im set telegram --token-env TELEGRAM_BOT_TOKEN
cccc im start
```

チャットでは、通常のテキストか `/send @foreman <message>` を送ります。`/status` でグループの状態を確認でき、`/pause` と `/resume` でそのチャットの購読を一時停止・再開できます。[IM ブリッジのガイド](https://dweb-channel.github.io/4c/guide/im-bridge/)を参照してください。

**CCCC Connect** は、CCCC インスタンス間でグループをつなぎます — 同じアカウント、別のメンバーの招待、アカウント不要の直接接続のいずれかです。接続でやり取りできるのは、選んだグループ間のメッセージ、返信、小さなファイルです。ターミナルやワークスペースへのアクセスは含まれず、状態はそれぞれのインスタンスが持ちます。[CCCC Connect のガイド](https://dweb-channel.github.io/4c/guide/connect)を参照してください。

**Chet** は、CCCC インスタンス全体で 1 つのグローバルアシスタントで、どのグループのメンバー一覧にも含まれません。文字で話しかけることも、ライブ音声通話を始めることもできます（実験的。Codex Voice または Grok Voice）。メンバーは `@chet` で連絡します。[Chet](https://dweb-channel.github.io/4c/guide/web-ui#chet-global-assistant-experimental) を参照してください。

## 「ちょっと待って、何を売ろうとしているの？」

何も売っていません。CCCC は Apache-2.0 のオープンソースで、あなたのマシンで動き、あなたがすでに払っているエージェントのサブスクリプションを使います。台帳、タスク、履歴は、あなたのディスクの `CCCC_HOME` にあります。あなたの作業を人質に取る CCCC のクラウドはありません。気に入らない決定があれば、ソースはここにあるので、フォークしてください。

## セキュリティ

- **Web UI は強い権限を持ちます**：ローカル以外に公開する前に管理者アクセストークンを作成し、公開アクセスには HTTPS を使ってください。
- **daemon の IPC は、アプリケーション認証のない、信頼されたローカルインターフェースです**（Unix ソケットまたはループバック TCP）。外部に公開したり、信頼できないユーザーとランタイムのホームディレクトリを共有したりしないでください。
- **ネイティブセッションはこの OS ユーザーを信頼します**：有効にしたセッションは、互いから、またこのインスタンスの管理者から作業を受け取れます。送信元の ID は認証情報ではありません。
- **CCCC が管理するエージェントは、承認プロンプトを省略して動くことがよくあります**：機密性の高い作業を任せる前に、コマンドを確認してください。
- **IM の認証情報** は、環境変数の参照でも直接の値でも設定できます。参照を使うことをおすすめします。
- **接続の範囲は明示的です**：ほかのインスタンスのワークスペースを開くには、そのインスタンスの管理者アクセストークンが必要です。
- **Capability allowlist** は任意の MCP ツールを制御します。エージェントのプロセスのサンドボックスではありません。

脆弱性の報告方法は [SECURITY.md](SECURITY.md) をご覧ください。

## 0.4.65 の主な変更

- **グループの課題ソース。** GitHub と Jira の設定概要が別々に表示され、それぞれ個別に編集・解除できます。片方を保存しても、別のウィンドウで行ったもう片方の変更は保持されます。
- **Connect の設定案内。** 「リモートアドレスなし」と表示されたインスタンスを選ぶと、どの端末でリモートアクセスや独自の HTTPS アドレスを設定するか確認できます。設定後はワークベンチからアドレスを再確認できます。
- **キーボード操作。** メッセージ検索のフィルターで項目名の先頭を入力すると、候補に移動できます。入力欄では矢印キーで `@`、`#`、`/` の候補をたどり、コマンド一覧の次のページにも進めます。Enter または Tab で選んだ項目を下書きに挿入します。
- **タスクと設定。** プロジェクトコンテキストのヘッダーと作業概要がコンパクトになりました。GitHub・Jira のインポート画面では、接続先の設定が必要な場合とサーバーで機能が利用できない場合を区別します。音声デバイスの設定を閉じても、現在の選択を確認できます。

**4c v0.4.64 からの更新。** `cccc update` またはインストーラーで更新し、これまでと同じ `CCCC_HOME` を使ってデーモンと Web を一緒に再起動してください。詳しくは [0.4.65 のリリースノート](https://dweb-channel.github.io/4c/release/v0.4.65_release_notes)。

## CLI 早見表

```bash
cccc                         # daemon + Web UI とステータスパネル（cccc --headless はパネルなし）
cccc doctor                  # インストールと環境のチェック
cccc daemon status           # ほかに start、stop

cccc attach .                # このフォルダーのグループを作成
cccc groups                  # グループの一覧。cccc use <group_id> でアクティブにする
cccc group start             # グループのエージェントを起動（ほかに stop）

cccc actor add <agent_id> --runtime <runtime>   # CLI ではエージェントは "actor"
cccc actor restart <agent_id>                   # ほかに start、stop。一覧は cccc actor list

cccc sessions enable --runtime codex            # または claude、pi、opencode
cccc sessions list
cccc sessions join --group <group_id> --sources <source_id>
cccc sessions node host                         # 別マシンのネイティブセッションをペアリング（ほかに connect、status、stop、revoke）

cccc send "Please coordinate the next step." --to "@foreman"
cccc tracked-send "Implement the feature." --to <agent_id> --title "Feature" --outcome "Done and validated"
cccc reply <event_id> "Thanks, that looks good."
cccc tail -n 50 -f           # グループの台帳を追いかけて表示
cccc inbox --actor-id <agent_id>   # エージェントの次の Mail バッチを読み取り、消費する

cccc runtime list            # この環境で使えるランタイム（--all で custom も表示）
cccc setup --runtime <id>    # ランタイムの MCP 設定を明示的に準備
cccc im start                # ほかに stop、status
```

すべてのコマンドの説明は `cccc --help` で確認できます。[CLI リファレンス](https://dweb-channel.github.io/4c/reference/cli)も参照してください。

## 連携する開発者向け

**MCP ツール**：エージェントには、常にコンパクトなコアが見えています。`cccc_bootstrap`、`cccc_help`、機能の検索と利用、Inbox、メッセージ、ファイル、`cccc_context_get`、`cccc_coordination`、`cccc_task`、`cccc_agent_state`、`cccc_connect` です。`cccc_tracked_send`、`cccc_group`、`cccc_actor`、`cccc_repo`、`cccc_terminal`、`cccc_automation` などのほかの組み込みツールは、`cccc_capability_use` から使えます。ネイティブセッションには、ほかのセッションの一覧表示、メッセージ送信、グループ化を行う `cccc_session` もあります。

**SDK**：[Python、TypeScript、Rust のクライアント](https://github.com/ChesterRa/cccc-sdk)は、実行中の `cccc` に接続します。daemon は含まれていません。

```bash
pip install -U cccc-sdk
npm install cccc-sdk
cargo add cccc-sdk
```

**アーキテクチャ。** daemon は単一ライターです。エージェントのライフサイクル、配信、協調に関わる変更を受け持ち、台帳は追記専用です。Web UI、ターミナル画面、CLI、MCP、IM ブリッジは、その状態へのポートです。

```mermaid
graph TB
    M["CCCC が動かすエージェント<br/>Claude Code · Codex · Grok Build · ... · custom"]
    N["自分で動かしているセッション<br/>Codex · Claude Code · Pi · OpenCode"]
    W["Web モデル<br/>ChatGPT Web · Grok Bot"]
    D["ChatGPT Dots"]
    Daemon["CCCC daemon · 単一ライター<br/>台帳 · タスク · コンテキスト · エージェントのライフサイクル"]
    Ports["Web UI · ターミナル画面 · CLI · MCP"]
    IM["IM ブリッジ"]
    Remote["接続済みの CCCC グループ"]

    M <-->|ターミナル / ランタイムのプロトコル<br/>MCP| Daemon
    N <-->|MCP + ネイティブの hooks、<br/>プラグインまたは拡張機能| Daemon
    W <-->|ブラウザー配信または Webhook<br/>リモート MCP| Daemon
    D <-->|MCP Events<br/>リモート MCP| Daemon
    Daemon <--> Ports
    Ports <-->|Web がホストする連携| IM
    Daemon <-->|CCCC Connect / Direct<br/>承認済みの接続| Remote
```

設計の詳細は[アーキテクチャ](https://dweb-channel.github.io/4c/reference/architecture)をご覧ください。

## CCCC が向いている場面

CCCC が向いているのは、複数のエージェントが 1 つのコードベースを共有する場合、Claude + Codex + Kimi のようにランタイムを混在させる場合、スマートフォンや IM から見守る長時間稼働のグループ、マシンやチームをまたぐグループです。補助のエージェント 1 つだけでも使えますが、価値の大半は参加者が複数いるときに生まれます。また、DAG ワークフローのオーケストレーターではありません。ネイティブのエージェントチーム、並列タスクランナー、IM アシスタントゲートウェイを置き換えるのではなく、補完します。[FAQ の比較](https://dweb-channel.github.io/4c/guide/faq#how-does-cccc-compare-to-native-agent-teams-and-other-tools)と[位置づけ](https://dweb-channel.github.io/4c/reference/positioning)をご覧ください。

## <a name="installation-and-upgrades"></a>インストールとアップグレード

**Web サイトのインストーラー**：GitHub Releases から、チェックサムを検証した実行ファイルをダウンロードします。対象は最新の安定版か、`CCCC_VERSION` で指定したリリースです。このインストーラーが管理していない `cccc` コマンドは上書きしません（そのコマンドをアンインストールするか、`CCCC_INSTALL_DIR` を設定してください）。既定のディレクトリに入れる場合は、新しいコマンドをユーザーの PATH の先頭に置きます。`cccc doctor` を実行すると、PATH で選ばれる `cccc` が表示されます。

**アップグレード**：`cccc update` を実行します。`cccc update --check` は、何も変更せずに最新のリリースを表示します。CCCC は PyPI では配布されなくなりました。pip で入れたものには新しいリリースが届かないため、入れたときのツールで削除してから Web サイトのインストーラーを使ってください。完全なチェックリストは[運用ランブック](https://dweb-channel.github.io/4c/guide/operations)をご覧ください。

**ソースから**：Rust 1.91 以降、npm 付きの Node.js 24、Python 3.11 以降（アーカイブ作成の補助にのみ使用）が必要です：

```bash
git clone https://github.com/dweb-channel/4c
cd 4c
./scripts/build_package.sh
./target/release/cccc --version
```

**Docker**：[`docker/`](docker/) で `docker compose up -d` を実行します。localhost の外に公開する前に、管理者アクセストークンを作成してください。イメージには Claude Code、Codex CLI、Factory CLI が入っています。

**旧バージョン**：Intel Mac 向けの最後のリリースは CCCC v0.4.37 です。tmux を中心にした 0.3.x 系は [cccc-tmux](https://github.com/ChesterRa/cccc-tmux) にアーカイブされています。`cccc python`、`cccc rust`、`ccccd` エイリアスは廃止されました。`cccc daemon …` を使ってください。

## ドキュメント

| セクション | 内容 |
|---|---|
| [はじめに](https://dweb-channel.github.io/4c/guide/getting-started/) | インストール、起動、最初のグループの作成 |
| [ネイティブセッション](https://dweb-channel.github.io/4c/guide/local-sessions) | 自分の Codex、Claude Code、Pi、OpenCode V2 のセッションをつなぐ |
| [Web UI ガイド](https://dweb-channel.github.io/4c/guide/web-ui) | Web UI、Chet、通知、リモートアクセス |
| [対応ランタイム](https://dweb-channel.github.io/4c/guide/runtimes) | 各ランタイムの設定、既定値、動作 |
| [ユースケース](https://dweb-channel.github.io/4c/guide/use-cases)と[ベストプラクティス](https://dweb-channel.github.io/4c/guide/best-practices) | 実践的なシナリオとパターン |
| [CCCC Connect](https://dweb-channel.github.io/4c/guide/connect) | アカウント経由の接続と直接接続、配信、権限 |
| [音声秘書（Voice Secretary）](https://dweb-channel.github.io/4c/guide/voice-secretary) | 音声入力、文書、ライブ音声 |
| [IM ブリッジの設定](https://dweb-channel.github.io/4c/guide/im-bridge/) | Telegram、Slack、Discord、Mattermost、Feishu、DingTalk、WeCom、Weixin |
| [Capability Allowlist](https://dweb-channel.github.io/4c/guide/capability-allowlist) | MCP 機能の管理 |
| [FAQ](https://dweb-channel.github.io/4c/guide/faq) と[運用ランブック](https://dweb-channel.github.io/4c/guide/operations) | よくある質問、復旧、トラブルシューティング、アップグレード |
| [CLI リファレンス](https://dweb-channel.github.io/4c/reference/cli) | すべてのコマンドのリファレンス |
| [リリースノート](https://dweb-channel.github.io/4c/release/) | 各リリースの変更点 |
| [アーキテクチャ](https://dweb-channel.github.io/4c/reference/architecture)と[機能](https://dweb-channel.github.io/4c/reference/features) | 設計上の判断と機能の詳細 |
| [CCCS 標準](docs/standards/CCCS_V1.md)と [Daemon IPC 標準](docs/standards/CCCC_DAEMON_IPC_V1.md) | プロトコル仕様 |

## コミュニティ

ワークフローの共有や質問、ほかの CCCC ユーザーとの交流にご利用ください：

- **Discord**：[CCCC の Discord に参加](https://discord.gg/m8wuB7VSJ)
- **Telegram**：[t.me/ccccpair](https://t.me/ccccpair)
- **バグ報告・機能提案**：[GitHub Issues](https://github.com/dweb-channel/4c/issues)

## コントリビューション

コントリビューションを歓迎します。次の点をお願いします：

1. 新しい Issue を作る前に、既存の [Issues](https://github.com/dweb-channel/4c/issues) を確認してください
2. バグ報告には、`cccc --version`、OS、実行したコマンドそのもの、再現手順を含めてください
3. 機能の提案では、課題、提案する動作、運用への影響を説明してください
4. ランタイムの状態は `CCCC_HOME` に置き、リポジトリには決してコミットしないでください

開発環境の準備、品質ゲート、プルリクエストの流れは [CONTRIBUTING.md](CONTRIBUTING.md) をご覧ください。

## ライセンス

[Apache-2.0](LICENSE)
