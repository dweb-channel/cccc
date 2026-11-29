import type { Actor, GroupMeta } from "../../types";
import { resolveActorRunningState } from "../../hooks/useActorDisplayState";
import { getRuntimeRingTone, type RuntimeRingTone } from "../../utils/runtimeRingTone";
import { getActorDisplayWorkingState } from "../../utils/terminalWorkingState";

/**
 * A bar speaks the member dock's vocabulary. "running" is the coarse tone of a Group that is
 * not selected: its member list is refetched only when a member starts or stops, so whether a
 * running member is working or idle right now is not known and must not be shown as either.
 * For the same reason "attention" in such a Group can lag: a member that fails without
 * stopping keeps its earlier tone until the Group is opened or a member starts or stops.
 */
export type ActorBarTone = RuntimeRingTone | "running";

/** What the selected Group knows live about a member, from the same hooks the dock uses. */
export interface LiveActorState {
  isRunning: boolean;
  workingState: string;
  /** Phase of the member's live reply, as the dock is drawing it; "" when there is none. */
  liveWorkPhase: string;
  /** The member's terminal is still waiting for its startup input past the shown delay. */
  startupWaiting: boolean;
}

/**
 * The dock's own ring rule decides the tone, so a member never reads differently in the
 * sidebar and in the dock. Without live state the rule runs on the fetched member alone and
 * its two running tones fold into "running".
 */
export function getActorBarTone(actor: Actor, live: LiveActorState | null): ActorBarTone {
  const state = live ?? {
    isRunning: resolveActorRunningState({ actor, actorStatusProvisional: false }).isRunning,
    workingState: getActorDisplayWorkingState(actor, null),
    liveWorkPhase: "",
    startupWaiting: false,
  };
  const tone = getRuntimeRingTone(
    { actor, liveWorkCard: state.liveWorkPhase ? { phase: state.liveWorkPhase } : null },
    state.isRunning,
    state.workingState,
    state.startupWaiting,
  );
  if (live) return tone;
  return tone === "active" || tone === "idle" ? "running" : tone;
}

/** Disabled members cannot run, so they get no bar. */
export function getBarActors(actors: readonly Actor[]): Actor[] {
  return actors.filter((actor) => actor.enabled !== false);
}

/**
 * The group's live runtime summary, which the daemon pushes for every Group. A change
 * means a member started or stopped, so a non-selected Group's bars refetch then.
 */
export function getGroupRuntimeKey(group: GroupMeta | undefined): string {
  if (!group) return "";
  const runtime = group.runtime_status;
  return [
    group.state ?? "",
    group.running ? 1 : 0,
    runtime?.lifecycle_state ?? "",
    runtime?.runtime_running ? 1 : 0,
    runtime?.running_actor_count ?? "",
  ].join("|");
}
