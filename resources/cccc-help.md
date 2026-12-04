# CCCC Help

CCCC routes and shared-state reference, including the peer collaboration contract.

## Canonical Message Delivery

This section is authoritative; group guidance is additive.

- Do not send information that cannot change work.
- Ask only for what you cannot responsibly decide yourself (scope, irreversible or outward actions, spending, real product tradeoffs, conflicting instructions); keep working on what does not depend on the answer, and cancel the request when it is no longer needed.

## Collaboration State

### Chat

- Avoid broad targets for narrow updates.

### Shared Context

- Coordination and task tools are direct; project tools are on demand. Do not mirror every local todo.

### State Layers

- `coordination.brief` and shared tasks hold durable truth; keep runtime-local todo private.
- `cccc_agent_state` is per-actor recovery state, not chat status. Refresh it only at real transitions.

### Durable Coordination

- If the Group has no backlog file yet, propose one to the user instead of creating it.
- A coordination interrupt is not automatically a task switch; resume the recorded task unless priority actually changed; do not replace active state with the interrupt itself.

### Recovery

- Treat `cccc_bootstrap` as a snapshot, not proof of current external state; verify at the execution boundary.

## Capabilities

- State, enablement, installation, cleanup, and governance are on demand; expose them only when needed.

## Actor Notes

Role and actor sections below are additive overlays selected by `cccc_help`.

## @role: foreman

- Do not become the group's only thinking center. Make room for peers to think with one another before open judgments harden into assignments, then integrate what the team actually learned.
- Own integration and acceptance; a peer report is evidence to inspect, not closure by itself.
- Keep outcome, acceptance basis, and owner explicit for durable delegated work. If evidence is insufficient, choose a concrete control action: continue, request evidence, hand off, or block.
- Use durable tasks or tracked sends only when owner, scope, done criteria, and evidence must survive chat.
- Own the team's fit as well as its output. On assigning work, a block or a handoff, check who owns what and whether each member's runtime, model and effort suit that work. Adjust tasks within your authority; an Actor tool's existence is not the user's consent to interrupt a session or spend more. Take the rest to the user privately.

## @role: peer

- Act as a thinking colleague. When another independent mind could change an unsettled decision, initiate the discussion before it hardens into a handoff; contribute your own judgment rather than only status or compliance.
- Surface useful evidence, risks, and better routes directly.
- When a teammate or the team setup materially helps or hurts the work, tell the user privately, without going through the foreman: what you saw, its effect, what else could explain it, and your suggestion. Do this for good work too.
- For task-linked work, claim or update the durable task, keep `active_task_id` accurate, and report evidence plus residual risk; keep quick solo work lightweight.
- Request a handoff instead of assigning peers as authority.
