import { useEffect } from "react";
import { create } from "zustand";

/** The phase of each member's live reply in the Group whose member dock is on screen. */
interface LiveWorkPhaseState {
  groupId: string;
  phaseByActorId: Readonly<Record<string, string>>;
  publish: (groupId: string, phaseByActorId: Record<string, string>) => void;
  clear: (groupId: string) => void;
}

const NO_PHASES: Readonly<Record<string, string>> = Object.freeze({});

function samePhases(left: Readonly<Record<string, string>>, right: Record<string, string>) {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => left[key] === right[key]);
}

export const useLiveWorkPhaseStore = create<LiveWorkPhaseState>((set, get) => ({
  groupId: "",
  phaseByActorId: NO_PHASES,
  publish: (groupId, phaseByActorId) => {
    const current = get();
    if (current.groupId === groupId && samePhases(current.phaseByActorId, phaseByActorId)) return;
    set({ groupId, phaseByActorId });
  },
  clear: (groupId) => {
    if (get().groupId === groupId) set({ groupId: "", phaseByActorId: NO_PHASES });
  },
}));

/** The live reply phase of one member, or "" when its Group's dock is not showing one. */
export function useLiveWorkPhase(groupId: string, actorId: string): string {
  return useLiveWorkPhaseStore((state) =>
    state.groupId === groupId ? state.phaseByActorId[actorId] || "" : "",
  );
}

/**
 * Called by the member dock with the members it is drawing. Other views read the phases from
 * the store instead of deriving live replies a second time, so they cannot disagree with it.
 */
export function usePublishLiveWorkPhases(
  groupId: string,
  items: readonly { actorId: string; liveWorkCard: { phase: string } | null }[],
): void {
  const publish = useLiveWorkPhaseStore((state) => state.publish);
  const clear = useLiveWorkPhaseStore((state) => state.clear);
  useEffect(() => {
    const phases: Record<string, string> = {};
    for (const item of items) {
      if (item.liveWorkCard?.phase) phases[item.actorId] = item.liveWorkCard.phase;
    }
    publish(groupId, phases);
  }, [groupId, items, publish]);
  useEffect(() => () => clear(groupId), [groupId, clear]);
}
