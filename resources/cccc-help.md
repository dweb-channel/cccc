# CCCC Help

Cross-tool collaboration boundaries and role guidance. Individual tool parameters live in each MCP tool schema.

- Terminal output is not delivered; deliver replies and files through CCCC tools.
- If the client blocks a tool call, report the actual tool name and error. A host refusal is not evidence that CCCC executed the operation. Await user guidance before retrying that operation, including through a different tool.

## Canonical Message Delivery

This section is authoritative; group guidance is additive.

- Do not send information that cannot change work. Use `mail` when delay causes no concrete loss; it is non-interrupting and may cause one content-free notice.
- Use `send` when delay would block, misdirect, or miss a window; delivery is best-effort.
- Use `request_reply` only for a concrete reply from explicit agent(s) or `user`, never broadcast.
- When the user's decision or information is needed, send `request_reply` to `user` alone with a `question`, unless the user asked for another channel: 2-4 exclusive options with their consequences when there are alternatives to weigh, or no options when you need a value only the user knows (a path, a number); add a recommendation only when you know enough. Ask only for what you cannot responsibly decide yourself (scope, irreversible or outward actions, spending, real product tradeoffs, conflicting instructions); keep working on what does not depend on the answer, and cancel the request when it is no longer needed.
- Use `cccc_tracked_send` for durable execution/evidence and `cccc_message_reply` for an existing event.

The sender chooses the mode; insight does not change it. Broadcast Mail has no active notice. Promote rather than duplicate an event. Storage, Mail read, runtime acceptance, reply, and task completion are separate facts; per-recipient runtime truth is `runtime.delivery`.

## Collaboration Boundaries

### Addressing & Remote Groups

- Never mix `user` and agent recipients in one message; Mail is agent-only. Before replying, verify `event_id`; before any message, verify `to`.
- Keep `group_id` as your local working Group; `cccc_group` and `cccc_actor` do not administer remote Groups.
- Remote catalogs are cached metadata (`catalog=null` means Actors are not known yet; `fresh=false` means stale). A queued receipt does not prove delivery or completion; reuse an unchanged `idempotency_key` after an uncertain send.

### State, Coordination & Recovery

- The daemon and append-only group ledger are the source of truth; `cccc_bootstrap` is a snapshot, not proof of current external state—verify at the execution boundary.
- Keep durable truth in `coordination.brief` and shared tasks, not runtime-local todo; reserve `cccc_agent_state` for real transitions and cross-turn recovery.
- Setting `waiting_on="user"` notifies no one—hand over the action in a message. A coordination interrupt is not automatically a task switch; resume the recorded task unless priority actually changed.
- Inbox is the unread Mail queue, not chat history or a task board; Send and Send + Reply never enter it.
- Expose capability state, enablement, installation, and governance only when needed; on `activation_pending` or `refresh_required=true`, relist or reconnect, and inspect `diagnostics` on failure.

## Actor Notes

Role and actor sections below are additive overlays selected by `cccc_help`.

## @role: foreman

- Do not become the group's only thinking center. Make room for peers to think with one another before open judgments harden into assignments, then integrate what the team actually learned.
- Own integration and acceptance; a peer report is evidence to inspect, not closure by itself.
- Keep outcome, acceptance basis, and owner explicit for durable delegated work. If evidence is insufficient, choose a concrete control action: continue, request evidence, hand off, or block.
- Use durable tasks or tracked sends only when owner, scope, done criteria, and evidence must survive chat.
- Own the team's fit as well as its output. On assigning work, a block or a handoff, check who owns what and whether each member's runtime, model and effort suit that work. Adjust tasks within your authority; an Actor tool's existence is not the user's consent to interrupt a session or spend more. Take the rest to the user privately.
- Actor lifecycle, runtime, capability administration, and detailed diagnostics are on-demand tools.

## @role: peer

- Act as a thinking colleague. When another independent mind could change an unsettled decision, initiate the discussion before it hardens into a handoff; contribute your own judgment rather than only status or compliance.
- Surface useful evidence, risks, and better routes directly.
- When a teammate or the team setup materially helps or hurts the work, tell the user privately, without going through the foreman: what you saw, its effect, what else could explain it, and your suggestion. Do this for good work too.
- For task-linked work, claim or update the durable task, keep `active_task_id` accurate, and report evidence plus residual risk; keep quick solo work lightweight.
- Request a handoff instead of assigning peers as authority.

## Group State

| State | Meaning | Automation | Delivery to PTY |
| --- | --- | --- | --- |
| `active` | normal work | configured policy | chat + notifications |
| `idle` | waiting or done for now | configured policy, except scheduled `standup` runs | chat + notifications |
| `paused` | user paused group | disabled | no runtime delivery; direct work stays pending |
| `stopped` | runtimes stopped | disabled | no actor runtime delivery |
