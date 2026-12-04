import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { Actor } from "../types";
import { useComposerStore } from "./useComposerStore";
import { useGroupStore } from "./useGroupStore";

describe("group selection", () => {
  const actors: Actor[] = [
    { id: "implementer", role: "peer", runtime: "codex", runner: "headless", running: true },
  ];

  beforeEach(() => {
    useGroupStore.setState({
      selectedGroupId: "g_active",
      actors,
      selectedGroupActorsHydrating: false,
      selectedGroupActorStatusProvisional: false,
    });
    useComposerStore.setState({ activeGroupId: "g_active", destGroupId: "g_active" });
  });

  it("still repairs composer ownership during an idempotent group selection", () => {
    useComposerStore.setState({ activeGroupId: "g_stale", destGroupId: "g_stale" });

    useGroupStore.getState().setSelectedGroupId("g_active");

    expect(useComposerStore.getState().activeGroupId).toBe("g_active");
    expect(useComposerStore.getState().destGroupId).toBe("g_active");
    expect(useGroupStore.getState().selectedGroupActorsHydrating).toBe(false);
    expect(useGroupStore.getState().selectedGroupActorStatusProvisional).toBe(false);
  });

  it("replaces the Group's running observation when the daemon reports it unobservable", () => {
    const observed = {
      lifecycle_state: "active",
      runtime_running: true,
      running_actor_count: 2,
      has_running_foreman: true,
    };
    useGroupStore.setState({
      groups: [{ group_id: "g_active", running: true, state: "active", runtime_status: observed }],
      groupDoc: { group_id: "g_active", running: true, state: "active", runtime_status: observed },
    });

    useGroupStore
      .getState()
      .updateGroupRuntimeState("g_active", { lifecycle_state: "active", available: false });

    const { groups, groupDoc } = useGroupStore.getState();
    const unobservable = { lifecycle_state: "active", available: false };
    expect(groups[0].runtime_status).toEqual(unobservable);
    expect(groups[0].running).toBeUndefined();
    expect(groupDoc?.runtime_status).toEqual(unobservable);
    expect(groupDoc?.running).toBeUndefined();
  });

  it("takes a new usage report from activity and keeps the shown one when the field is absent", () => {
    const usage = {
      windows: [
        {
          id: "five_hour",
          label_key: "five_hour",
          window_minutes: 300,
          used_percent: 40,
          resets_at: "2026-12-01T00:00:00Z",
          reached: false,
          stale: false,
        },
      ],
      plan: null,
      source: "claude_statusline",
      updated_at: "2026-11-30T09:00:00Z",
    };
    const store = useGroupStore.getState();
    // Same working state as before: only the report changed.
    store.updateActorActivity(
      [{ id: "implementer", running: true, usage_limits: usage }],
      "g_active",
    );
    expect(useGroupStore.getState().actors[0].usage_limits).toEqual(usage);

    store.updateActorActivity([{ id: "implementer", running: true }], "g_active");
    expect(useGroupStore.getState().actors[0].usage_limits).toEqual(usage);

    store.updateActorActivity(
      [{ id: "implementer", running: true, usage_limits: null }],
      "g_active",
    );
    expect(useGroupStore.getState().actors[0].usage_limits).toBeNull();
  });

  it("ignores actor activity delivered by the previous group after selection changes", () => {
    useGroupStore
      .getState()
      .updateActorActivity(
        [{ id: "implementer", running: false, effective_working_state: "stopped" }],
        "g_previous",
      );

    expect(useGroupStore.getState().actors).toBe(actors);
    expect(useGroupStore.getState().actors[0].running).toBe(true);
  });
});
