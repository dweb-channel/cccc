# Architecture

> CCCC = Collaborative Code Coordination Center
>
> A global AI Agent collaboration hub: a single daemon manages multiple working groups, with Web/CLI/IM as entry points.

## Core Concepts

### Working Group

- Like an IM group chat, but with execution/delivery capabilities
- Each group has an append-only ledger (event stream)
- Can bind multiple Scopes (project directories)

### Actor

- **Foreman**: Coordinator + Executor (the first actor in member order is foreman, whether or not it is running)
- **Peer**: Independent expert (other actors)
- CLI Runtimes expose their native terminal; capable Runtimes pair it with a structured background protocol on the same session. Web Model uses browser/remote-MCP delivery.

### Ledger

- Authoritative message and collaboration event history: `~/.cccc/groups/<group_id>/ledger.jsonl`
- Append-only events support history, delivery/read/reply projections, and audit
- Group configuration lives in `group.yaml`; tasks and coordination state live in `context/`. The ledger alone is not a backup of all CCCC state.

## Directory Layout

`cccc home` prints the active data directory (default `~/.cccc`).
The [home layout](https://github.com/dweb-channel/4c/blob/main/crates/cccc-core/src/home.rs)
locates the registry, daemon and groups. The [Context storage layout](https://github.com/dweb-channel/4c/blob/main/crates/cccc-core/src/context/yaml_storage.rs)
locates the brief, task files, actor state and revision record inside each Group.
The [operations runbook](../guide/operations.md) lists the daemon socket and log.

The `context/` files are the one authoritative coordination store. Older preview
`state/context.json` files are imported once without deleting the source; new
writes never create a second implementation-specific task store.

The native daemon retains the final 0.4.35 control-plane paths and schemas:

| State | Authoritative path |
|---|---|
| Global settings | `settings.yaml` |
| Actor profiles | `state/actor_profiles/profiles.json` |
| Profile private environment | `state/secrets/actor_profiles/*.json` |
| Actor private environment | `state/secrets/actors/<group_id>/*.json` |
| Mail Inbox cursors | `groups/<group_id>/state/read_cursors.json` |
| Automation runtime state | `groups/<group_id>/state/automation.json` |
| Capability catalog and bindings | `state/capabilities/catalog.json`, `state/capabilities/state.json` |
| Capability allowlist overlay | `config/capability-allowlist.user.yaml` |

Files from the earlier preview layout are migration inputs, not parallel runtime
stores. Canonical data wins on conflicts, migration is idempotent, and subsequent
writes go only to the canonical path. Frozen 0.4.35 homes and native tests cover
the supported migration boundary, including group-copy packages.

## Architecture and Ownership

CCCC is a modular native application. One daemon owns the shared collaboration
control plane; entry points and integration hosts use its IPC contract. A Rust
crate boundary is not necessarily a process boundary.

```text
Browser UI ── HTTP / WebSocket / SSE ── Web host
                                           │
CLI and MCP collaboration tools ─────────── IPC ── Daemon
                                                    │
                                      Group / Context / Ledger
                                                    │
                                      Actor runtime supervision
```

The Web host also owns browser and media integrations, including Voice Analyst
sessions and IM workers. These resources are not roster Actors. MCP additionally
hosts local command tools. Persistent command sessions carry their owning Home;
MCP shutdown releases only those sessions, leaving other hosts and Actor/Analyst
runtimes alone. Their process-local state does not replace Group
configuration, message history, authorization, or delivery facts.

Finite MCP shell/Git commands, optional workspace Git decorations, and daemon
MCP-setup helpers share the runtime's bounded command capture function. It feeds
stdin while draining both output
streams, applies one deadline, and releases the existing process-group / Windows
Job owner on completion or cancellation. Shell results report truncation; setup
helpers reject oversized output rather than interpreting partial configuration.
The synchronous adapter is scoped to the call and adds no permanent executor.
This boundary is intentionally separate from persistent sessions and provider
commands such as Claude Agent View background launch, which must retain their
provider-owned service after the launcher exits.

The CLI and standalone Web/MCP application packages compile the same content
fingerprint of workspace sources and bundled resources. Their entry points
register it before starting services. Core holds the immutable process identity;
it and the daemon do not depend on the full-workspace hash producer. Web/MCP
libraries still share their application's build script and can rebuild when its
hash changes. An embedding without a compiled application identity reports no
source fingerprint rather than reading the checkout or inventing a value. Web
assets keep their separate served-bundle identity.

### Logical Modules

Cargo reports each workspace member's name, manifest path, purpose and dependencies:

```bash
cargo metadata --no-deps --offline --format-version 1
```

`python3 scripts/check_crate_boundaries.py` checks the direct internal dependency
declarations below, including optional, target-specific, build and test dependencies.

<<< ../../scripts/check_crate_boundaries.py#forbidden-crate-edges

The CLI composes the entry points. The IPC client distinguishes failure to
connect from a missing reply after submission. The runtime owns the native
process and terminal. The daemon authorizes shared changes made through the ports.

Managed provider protocols currently live under the daemon's
`ops/codex_voice_analyst/` module and are shared by Actor and Voice Analyst
sessions. The historical module name does not imply that Actor execution depends
on an active Voice call. Codex, ACP, Claude and OpenCode-family protocol differences
remain local to their adapters; the Web host reuses the Analyst library code in
its own process.

### State Authority

| Fact | Owner / authoritative representation | Derived or temporary state |
|---|---|---|
| Group and Actor configuration | Daemon operations and `group.yaml` | Registry summaries and UI snapshots |
| Tasks and coordination context | Context operations and `context/` with `ctxv:*` revisions | Rendered prompts and context views |
| Messages, delivery/read/reply events | Daemon and Group ledger | Search indexes, inbox projections and notification eligibility |
| Runtime execution | Owning host and provider session | Status snapshots, retained terminal output and activity previews |
| Browser interaction and media | Browser / Web host | Selected view, transcript display, media tracks and connections |

State files use their own atomic-write and concurrency mechanisms. This is not a
fully event-sourced application or a transaction spanning all files. Operations
must expose partial failure and preserve the identity needed for safe recovery.
For example, a Web diarization completion updates its canonical session and asks
the daemon to append the completion event in the same operation; the Web host
never appends that event independently.

Context authorizes operations in order against one locked working copy, then
persists only after the complete batch passes validation. Unreadable canonical
files fail explicitly. A revision is reserved before payload writes so an I/O
failure cannot leave changed files accepting an old compare-and-swap token;
callers reload after such an error because there is no multi-file rollback.

Ledger followers use the stable append/compaction lock for their initial
snapshot. Established polling skips a busy writer without advancing its cursor,
so another Group can still be polled. Ordinary appends use byte offsets; archive
source changes use the existing reverse reader and stop at the last event ID.
This preserves unseen events across rotation/refill without loading the old
historical prefix into an index or adding a second replay store. Compressed
archives require sequential decompression; their retained output still begins
at the cursor.

Maintenance validates and hashes ledger records in one streaming pass under the
writer lock. It does not populate the query index or retain the entire history;
unreadable Event objects fail before snapshot publication or rotation. Queries
that need random access still use the existing weighted index cache. Delivery,
turn recovery, queue counts, and reminder projections borrow that index and copy
only their results. They release the read guard before appending new events.
Reminder scans stop before loading history when no Actor is eligible. These
boundaries avoid repeated full-history copies without introducing a second cache
or changing the ledger's authority; large active query indexes still consume
memory proportional to their history.

Cold or invalidated query indexes capture source revisions and events under the
same shared append/compaction lock. Appenders release the writer lock before
updating the index; a late callback cannot apply an already-indexed event again.
Cache removal updates its bookkeeping under the global mutex, then releases the
removed index outside that mutex so deallocation does not block other Groups.
The cache budget is an eviction policy, not a process RSS ceiling: active readers
and one oversized history can retain additional memory.

### Dispatch and Lifecycle

Each ordinary operation declares its handler and access policy together in a
pure resolver. The dispatcher uses that declaration to acquire global or Group
read/write permits before executing the handler. Adding an operation does not
require updating a separate operation-name whitelist. Cross-Group mutations
retain global serialization; authorization remains in the operation itself.

Some live resources own their synchronization. Completion, polling and input
paths that must stay available during lifecycle draining use that resource
ownership explicitly. New Bridge work still participates in global draining.
MCP catalog discovery during Actor startup cannot wait behind a global writer
that is itself waiting for startup to finish. Terminal I/O and cancellation must
not retain the session state mutex while blocked on a child process.

The `term_attach` and `events_stream` operations upgrade the connection protocol
and are handled by dedicated stream owners before ordinary dispatch. Their
subscription/attachment lifetimes differ from a request/response permit.

Finite auxiliary probes also have explicit limits: DeepSeek's Node version probe
has a five-second deadline and bounded output, and Tailscale up/down has a
30-second deadline using the same owned-command capture. A Tailscale timeout is
an uncertain external outcome, not a rollback or an automatic retry. Persistent
provider services and tunnel supervisors keep their own lifecycle interfaces.


The dependency direction and single local control plane are deliberate. Moving
media into the daemon, introducing a generic provider plugin system, or turning
all durable state into event replay requires a concrete benefit beyond tidier
layer diagrams.

## Ledger Schema (v1)

### Event Envelope

[CCCS event envelope](../standards/CCCS_V1.md#_4-event-envelope-normative) defines the fields, ordering and forward compatibility.

### Known Kinds

| Kind | Description |
|------|-------------|
| `group.create` | Create a working group |
| `group.update` | Update group metadata |
| `group.attach` | Attach a scope to a working group |
| `group.detach_scope` | Detach a scope from a working group |
| `group.set_active_scope` | Select the active scope for a group |
| `group.start` | Start group runtime actors |
| `group.stop` | Stop group runtime actors |
| `group.set_state` | Set group lifecycle state |
| `group.settings_update` | Update group settings |
| `group.automation_update` | Update group automation configuration |
| `actor.add` | Add an actor |
| `actor.update` | Update actor metadata/configuration |
| `actor.set_role` | Set actor role |
| `actor.start` | Start an actor runtime |
| `actor.stop` | Stop an actor runtime |
| `actor.restart` | Restart an actor runtime |
| `actor.new_session` | Start a fresh provider session for an actor |
| `actor.remove` | Remove an actor |
| `actor.activity` | Runtime activity/status snapshot |
| `context.sync` | Context/control-plane sync event |
| `chat.message` | Chat message |
| `chat.cross_group_receipt` | Source-group receipt that links a cross-group send to its destination event |
| `chat.stream` | Progressive stream chunk/update |
| `mail.read` | Consuming Mail cursor boundary |
| `chat.reply_request.cancelled` | Cancels remaining reply obligations |
| `runtime.delivery` | Per-recipient runtime handoff evidence |
| `chat.reaction` | Chat reaction |
| `system.notify` | System notifications, including bounded Mail/reply notices |
| `assistant.settings_update` | Update built-in assistant settings |
| `assistant.status_update` | Update built-in assistant lifecycle/health |
| `assistant.voice.document` | Voice Secretary working document save/update/archive marker |
| `assistant.voice.input` | Voice Secretary transcript/input ingestion marker |
| `assistant.voice.prompt_draft` | Voice Secretary composer prompt draft submit/ack marker |
| `assistant.voice.request` | Voice Secretary structured action request marker |
| `assistant.voice.session` | Voice Secretary recording session status/artifact marker |
| `presentation.publish` | Publish a presentation rail card |
| `presentation.clear` | Clear presentation rail card(s) |

### `chat.message` Data

The [chat message contract](../standards/CCCS_V1.md#_6-1-chat-message) defines
`message_mode`, reply links, attachments and references.

### Recipient Semantics (`to` field)

The Group's `default_send_to` resolves an omitted recipient list before append.
[Recipient routing](../standards/CCCS_V1.md#_5-recipient-routing-semantics) defines tokens, audience domains and delivery-mode restrictions.

## Files and Attachments

### Design Principles

- **Ledger stores only references, not large binaries**: Large text/attachments go to `CCCC_HOME` blobs (e.g., `groups/<group_id>/state/blobs/`).
- **No automatic writes to repo by default**: Attachments belong to the runtime domain (`CCCC_HOME`); if needed in scope/repo, user/agent explicitly copies/exports.
- **Content is portable**: Attachments use `sha256` as stable identity, allowing future cross-group/repo copy and reference rewriting.

## Roles and Permissions

### Role Definitions

- **Foreman = Coordinator + Worker**
  - Does actual work, not just task assignment
  - Extra coordination duties (by default receives messages sent without a target)
  - Can add/start/stop any actor

- **Peer = Independent Expert**
  - Has independent professional judgment
  - Can challenge foreman decisions
  - Can only manage self

### Permission Matrix

The daemon applies the following rules to the caller, action and target.

<<< ../../crates/cccc-core/src/permissions.rs#actor_lifecycle_permission

## MCP Server

MCP is exposed as an action-oriented surface. Tool count is intentionally not hardcoded, because optional capability packs can add more tools when enabled.

The surface is best understood as capability groups instead of a fixed namespace/tool count. Each group can expose one or more MCP tools, and some groups use action-style wrappers rather than one-tool-per-operation naming.

Repository instruction loading belongs to each runtime. CCCC does not discover,
merge, or inject `AGENTS.md` into runtime prompts; Actors without local runtime
file access can read it through the existing `cccc_file` tool. The Web editor
reads and writes only the active workspace root's file through
`GET/PUT /api/v1/groups/{group_id}/agents_md`. GET returns `content`, `path`, and
`exists`; PUT takes `content` and the displayed `expected_path`, rejecting a
changed workspace with HTTP 409. For a Group without a project folder, both
answer HTTP 404 with the error code `group_has_no_scope`. File saves do not
mutate Context state or reload runtime sessions. The optional team notification
is a separate chat send.

The repository backlog is a Markdown file the user keeps in the Group's project
folder: `##` headings are sections and `###` headings are topics. The file is
the only copy; CCCC does not export, sync or commit it, and Git tracking is
optional. Creating it from the Web proposes `BACKLOG.md` and, in a Git
repository, a rule in the clone's local exclude file, so `git add -A` leaves it
out.
The daemon parses and edits the file in place for both the Web
(`GET /api/v1/groups/{group_id}/backlog`, `POST /api/v1/groups/{group_id}/backlog/{op}`)
and the `cccc_backlog` tool. Every write to an existing topic is fenced on the
whole-file SHA-256, and a task made from a topic records
`source:{kind:"backlog",scope_key,path,entry_id}`. Older references may omit `kind`.
The Markdown file contains only topic IDs. The
read-only exhibit Web refuses all backlog routes. Operations, the snapshot and
error codes are specified in the daemon IPC standard under "Repository backlog".

The task board and `cccc_tracker` can import issues from a Group's configured
GitHub repository or Jira project. A tracker source records the provider, issue
identity and last refresh time. Both ports share the same import identity and
Context permissions. An explicit refresh updates the local task from the issue.
The daemon IPC standard describes the configuration and field mapping under
“Issue trackers”.

### Core Collaboration Capability Groups

- Session and guidance: `cccc_bootstrap`, `cccc_help`
- Messaging and files: `cccc_inbox_read`, `cccc_message_history`, `cccc_message_send`, `cccc_message_reply`, `cccc_file`, `cccc_file_send`
- Group and actor control: `cccc_group`, `cccc_actor`
- Coordination and state: `cccc_context_get`, `cccc_coordination`, `cccc_task`, `cccc_backlog`, `cccc_tracker`, `cccc_agent_state`, `cccc_context_sync`
- Automation: `cccc_automation`

### Capability-Managed and Optional Groups

- These capability groups expand the surface without hardcoding a fixed namespace count. The current grouped tools include lifecycle and pack control (`cccc_capability_search`, `cccc_capability_enable`, `cccc_capability_block`, `cccc_capability_state`, `cccc_capability_import`, `cccc_capability_uninstall`, `cccc_capability_use`).
- Terminal and diagnostics: `cccc_terminal`, `cccc_debug`
- IM binding: `cccc_im_bind`

## Tech Stack

| Layer | Technology |
|-------|------------|
| Kernel/Daemon | Rust |
| Web Port | Rust + Axum |
| Web UI | React + TypeScript + Vite + Tailwind + xterm.js |
| MCP | stdio mode, JSON-RPC |

## Source Structure

The [workspace manifest](https://github.com/dweb-channel/4c/blob/main/Cargo.toml)
lists the source directories. Use the metadata command under [Logical Modules](#logical-modules)
to include platform-specific helpers and resolve renamed package dependencies.
