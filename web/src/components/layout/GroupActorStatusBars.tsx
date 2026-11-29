import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Actor } from "../../types";
import { fetchActors } from "../../services/api/actors";
import { getCachedGroupActors } from "../../stores/groupStoreCore";
import { useGroupStore } from "../../stores/useGroupStore";
import { useLiveWorkPhase } from "../../stores/useLiveWorkPhaseStore";
import { useActorDisplayState } from "../../hooks/useActorDisplayState";
import { useStartupInputWaiting } from "../../hooks/useStartupInputWaiting";
import { classNames } from "../../utils/classNames";
import {
  type ActorBarTone,
  getActorBarTone,
  getBarActors,
  getGroupRuntimeKey,
} from "./groupActorStatusModel";

const moduleActorsCache = new Map<string, { actors: Actor[]; timestamp: number }>();
const CACHE_TTL_MS = 10_000;

interface GroupActorStatusBarsProps {
  groupId: string;
  className?: string;
}

/**
 * One thin bar per enabled member under a Group's name, in member order, coloured as the
 * member dock colours it: working, idle, needing attention, or stopped (a broken line).
 */
export function GroupActorStatusBars({ groupId, className }: GroupActorStatusBarsProps) {
  const { t } = useTranslation("actors");
  const gid = String(groupId || "").trim();
  const selectedGroupId = useGroupStore((state) => state.selectedGroupId);
  const selectedActors = useGroupStore((state) => state.actors);
  const runtimeKey = useGroupStore((state) =>
    getGroupRuntimeKey(state.groups.find((group) => group.group_id === gid)),
  );

  const isSelected = gid === selectedGroupId;

  const [cachedActors, setCachedActors] = useState<Actor[]>(() => {
    if (isSelected && selectedActors.length > 0) return selectedActors;
    const storeCached = getCachedGroupActors(gid);
    if (storeCached.length > 0) return storeCached;
    return moduleActorsCache.get(gid)?.actors || [];
  });

  const actors = getBarActors(isSelected ? selectedActors : cachedActors);
  const lastRuntimeKey = useRef(runtimeKey);

  useEffect(() => {
    if (isSelected || !gid) return;

    // A runtime change (a member started or stopped) makes any cached list stale.
    const runtimeChanged = lastRuntimeKey.current !== runtimeKey;
    lastRuntimeKey.current = runtimeKey;
    const memoryCache = moduleActorsCache.get(gid);
    const now = Date.now();
    if (!runtimeChanged && memoryCache && now - memoryCache.timestamp < CACHE_TTL_MS) {
      setCachedActors(memoryCache.actors);
      return;
    }

    let cancelled = false;
    void fetchActors(gid)
      .then((resp) => {
        if (cancelled) return;
        if (resp.ok && resp.result?.actors) {
          const fetched = resp.result.actors;
          moduleActorsCache.set(gid, { actors: fetched, timestamp: Date.now() });
          setCachedActors(fetched);
        }
      })
      .catch(() => {
        // A failed fetch keeps the bars already shown.
      });

    return () => {
      cancelled = true;
    };
  }, [gid, isSelected, runtimeKey]);

  if (actors.length === 0) return null;

  return (
    <div
      data-group-actor-bars={gid}
      className={classNames("flex w-full items-center gap-1 overflow-hidden", className)}
      role="img"
      aria-label={t("memberBarsLabel", { count: actors.length })}
    >
      {actors.map((actor) =>
        isSelected ? (
          <LiveActorBar key={actor.id} groupId={gid} actor={actor} />
        ) : (
          <ActorBar key={actor.id} actor={actor} tone={getActorBarTone(actor, null)} />
        ),
      )}
    </div>
  );
}

/** The selected Group's members carry live signals, exactly as in the member dock. */
function LiveActorBar({ groupId, actor }: { groupId: string; actor: Actor }) {
  const { isRunning, workingState } = useActorDisplayState({ groupId, actor });
  const liveWorkPhase = useLiveWorkPhase(groupId, actor.id);
  const startupWaiting = useStartupInputWaiting(groupId, actor);
  const tone = getActorBarTone(actor, { isRunning, workingState, liveWorkPhase, startupWaiting });
  return <ActorBar actor={actor} tone={tone} />;
}

const TONE_LABEL_KEY: Record<ActorBarTone, string> = {
  active: "working",
  idle: "running",
  running: "running",
  attention: "needsAttention",
  stopped: "stopped",
};

function ActorBar({ actor, tone }: { actor: Actor; tone: ActorBarTone }) {
  const { t } = useTranslation("actors");
  return (
    <span
      data-actor-bar-tone={tone}
      className={classNames(
        "h-[2px] min-w-[8px] max-w-[40px] flex-1 rounded-full transition-colors duration-300",
        // Muted hues without glow, so state reads without shouting.
        tone === "active" && "bg-emerald-600/80 dark:bg-emerald-400/60",
        tone === "attention" && "bg-amber-500/80 dark:bg-amber-300/60",
        (tone === "idle" || tone === "running") && "bg-zinc-500/80 dark:bg-zinc-300/75",
        // A stopped member is a broken line, so running and not running differ by shape as
        // well as by shade.
        tone === "stopped" &&
          "bg-[repeating-linear-gradient(90deg,currentColor_0_3px,transparent_3px_6px)] text-zinc-400 dark:text-zinc-500/80",
      )}
      title={`${actor.title || actor.id} (${t(TONE_LABEL_KEY[tone])})`}
    />
  );
}
