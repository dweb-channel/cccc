// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { GroupActorStatusBars } from "./GroupActorStatusBars";
import { getActorBarTone, getBarActors, type LiveActorState } from "./groupActorStatusModel";
import { resolveActorRunningState } from "../../hooks/useActorDisplayState";
import { useGroupStore } from "../../stores/useGroupStore";
import { useLiveWorkPhaseStore } from "../../stores/useLiveWorkPhaseStore";
import type { Actor, GroupMeta } from "../../types";
import { getRuntimeRingTone } from "../../utils/runtimeRingTone";
import { getActorDisplayWorkingState } from "../../utils/terminalWorkingState";

// Network boundary: the bars fetch a non-selected Group's members from the API.
const { fetchActors } = vi.hoisted(() => ({ fetchActors: vi.fn() }));
vi.mock("../../services/api/actors", () => ({ fetchActors }));

const makeActor = (id: string, state?: string, running = true, enabled = true): Actor => ({
  id,
  title: id.toUpperCase(),
  running,
  enabled,
  effective_working_state: state,
});

const liveState = (actor: Actor, liveWorkPhase = "", startupWaiting = false): LiveActorState => ({
  isRunning: resolveActorRunningState({ actor, actorStatusProvisional: false }).isRunning,
  workingState: getActorDisplayWorkingState(actor, null),
  liveWorkPhase,
  startupWaiting,
});

describe("getActorBarTone", () => {
  const members = [
    makeActor("working", "working"),
    makeActor("idle", "idle"),
    makeActor("stuck", "stuck"),
    makeActor("error", "error"),
    makeActor("quiet", undefined),
    makeActor("stopped", "stopped", false),
  ];

  it("never reads a live member differently from the member dock's ring", () => {
    for (const actor of members) {
      for (const phase of ["", "pending", "streaming", "completed", "failed"]) {
        for (const startupWaiting of [false, true]) {
          const state = liveState(actor, phase, startupWaiting);
          const ring = getRuntimeRingTone(
            { actor, liveWorkCard: phase ? { phase } : null },
            state.isRunning,
            state.workingState,
            startupWaiting,
          );
          expect([actor.id, phase, startupWaiting, getActorBarTone(actor, state)]).toEqual([
            actor.id,
            phase,
            startupWaiting,
            ring,
          ]);
        }
      }
    }
  });

  it("counts a queued or streaming reply as work and a failed one as needing attention", () => {
    const idle = makeActor("a1", "idle");
    expect(getActorBarTone(idle, liveState(idle, "pending"))).toBe("active");
    expect(getActorBarTone(idle, liveState(idle, "streaming"))).toBe("active");
    expect(getActorBarTone(idle, liveState(idle, "failed"))).toBe("attention");
    expect(getActorBarTone(idle, liveState(idle, "completed"))).toBe("idle");
    expect(getActorBarTone(idle, liveState(idle, "", true))).toBe("attention");
  });

  it("only says running or not for a Group whose live state is not known", () => {
    expect(getActorBarTone(makeActor("a", "working"), null)).toBe("running");
    expect(getActorBarTone(makeActor("b", "idle"), null)).toBe("running");
    expect(getActorBarTone(makeActor("c", "stopped", false), null)).toBe("stopped");
  });

  it("draws no bar for a disabled member", () => {
    const bars = getBarActors([makeActor("on", "idle"), makeActor("off", "idle", false, false)]);
    expect(bars.map((actor) => actor.id)).toEqual(["on"]);
  });
});

describe("GroupActorStatusBars", () => {
  let host: HTMLDivElement;
  let root: Root;
  const tones = () =>
    [...host.querySelectorAll("[data-actor-bar-tone]")].map((bar) =>
      bar.getAttribute("data-actor-bar-tone"),
    );
  const group = (running_actor_count: number): GroupMeta =>
    ({ group_id: "group-2", title: "Other", runtime_status: { running_actor_count } }) as GroupMeta;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    fetchActors.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    useGroupStore.setState({ selectedGroupId: undefined, actors: [], groups: [] });
    useLiveWorkPhaseStore.setState({ groupId: "", phaseByActorId: {} });
  });

  it("shows the selected Group's members in order, live, and names each on hover", async () => {
    useGroupStore.setState({
      selectedGroupId: "group-1",
      actors: [
        makeActor("claude", "working"),
        makeActor("codex", "idle"),
        makeActor("off", "idle", true, false),
        makeActor("runner", "stopped", false),
      ],
    });
    await act(async () => root.render(<GroupActorStatusBars groupId="group-1" />));

    expect(tones()).toEqual(["active", "idle", "stopped"]);
    const titles = [...host.querySelectorAll("[data-actor-bar-tone]")].map((bar) =>
      bar.getAttribute("title"),
    );
    expect(titles).toEqual(["CLAUDE (working)", "CODEX (running)", "RUNNER (stopped)"]);
    expect(fetchActors).not.toHaveBeenCalled();
  });

  it("follows the reply phases the member dock publishes for the selected Group only", async () => {
    useGroupStore.setState({
      selectedGroupId: "group-1",
      actors: [makeActor("claude", "idle"), makeActor("codex", "idle")],
    });
    await act(async () => root.render(<GroupActorStatusBars groupId="group-1" />));
    expect(tones()).toEqual(["idle", "idle"]);

    await act(async () =>
      useLiveWorkPhaseStore.getState().publish("group-1", { claude: "streaming", codex: "failed" }),
    );
    expect(tones()).toEqual(["active", "attention"]);

    // Phases published for a different Group say nothing about these members.
    await act(async () =>
      useLiveWorkPhaseStore.getState().publish("group-2", { claude: "failed" }),
    );
    expect(tones()).toEqual(["idle", "idle"]);
  });

  it("fetches another Group's members, and fetches again when one starts or stops", async () => {
    fetchActors.mockResolvedValueOnce({
      ok: true,
      result: { actors: [makeActor("peer", "working"), makeActor("rest", "stopped", false)] },
    });
    useGroupStore.setState({ selectedGroupId: "group-1", actors: [], groups: [group(1)] });
    await act(async () => root.render(<GroupActorStatusBars groupId="group-2" />));

    expect(fetchActors).toHaveBeenCalledTimes(1);
    expect(tones()).toEqual(["running", "stopped"]);

    fetchActors.mockResolvedValueOnce({
      ok: true,
      result: { actors: [makeActor("peer", "working"), makeActor("rest", "idle")] },
    });
    await act(async () => useGroupStore.setState({ groups: [group(2)] }));

    expect(fetchActors).toHaveBeenCalledTimes(2);
    expect(tones()).toEqual(["running", "running"]);
  });

  it("draws nothing for a Group with no enabled members", async () => {
    useGroupStore.setState({
      selectedGroupId: "group-1",
      actors: [makeActor("off", "idle", true, false)],
    });
    await act(async () => root.render(<GroupActorStatusBars groupId="group-1" />));
    expect(host.querySelector("[data-group-actor-bars]")).toBeNull();
  });
});
