import type { Actor, GroupMeta } from "../../types";
import { resolveActorRunningState } from "../../hooks/useActorDisplayState";
import { getRuntimeRingTone, type RuntimeRingTone } from "../../utils/runtimeRingTone";
import { getActorDisplayWorkingState } from "../../utils/terminalWorkingState";

/**
 * A bar speaks the member dock's vocabulary. A Group that is not open is read from its member
 * list, which the sidebar refetches every few seconds (GROUP_BARS_REFRESH_MS), so its
 * working and idle states can lag by that much.
 */
export type ActorBarTone = RuntimeRingTone;

/** How often the bars of Groups that are not open read their members again. */
export const GROUP_BARS_REFRESH_MS = 15_000;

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
 * sidebar and in the dock. Without live state the rule runs on the fetched member alone,
 * whose working state the daemon reports.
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
  return tone;
}

/** Disabled members cannot run, so they get no bar. */
export function getBarActors(actors: readonly Actor[]): Actor[] {
  return actors.filter((actor) => actor.enabled !== false);
}

/**
 * The group's live runtime summary, which the daemon pushes for every Group. A change
 * means a member started or stopped, so a non-selected Group's bars refetch at once rather
 * than at the next refresh.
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
