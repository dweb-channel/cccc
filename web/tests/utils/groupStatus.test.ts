import { describe, expect, it } from "vite-plus/test";

import {
  getGroupRuntimeStatus,
  getGroupStatus,
  getGroupStatusFromSource,
} from "../../src/utils/groupStatus";

describe("getGroupStatus", () => {
  it("maps all running and lifecycle combinations", () => {
    for (const [running, state, key] of [
      [false, "paused", "paused"],
      [true, "paused", "paused"],
      [false, "stopped", "stop"],
      [true, "stopped", "stop"],
      [false, "active", "offline"],
      [false, "idle", "offline"],
      [false, undefined, "offline"],
      [true, "idle", "idle"],
      [true, "active", "run"],
      [true, undefined, "run"],
    ] as const) {
      expect(getGroupStatus(running, state).key, JSON.stringify([running, state, key])).toBe(key);
    }
  });
});

describe("getGroupStatusFromSource", () => {
  it("prefers the daemon's runtime status over the legacy Group fields", () => {
    expect(
      getGroupStatusFromSource({
        running: true,
        state: "active",
        runtime_status: {
          lifecycle_state: "active",
          runtime_running: false,
          running_actor_count: 0,
          has_running_foreman: false,
        },
      }).key,
    ).toBe("offline");
    expect(
      getGroupStatusFromSource({
        running: false,
        state: "active",
        runtime_status: {
          lifecycle_state: "stopped",
          runtime_running: false,
          running_actor_count: 0,
          has_running_foreman: false,
        },
      }).key,
    ).toBe("stop");
  });

  it("falls back to the Group fields when no runtime status is present", () => {
    expect(getGroupStatusFromSource({ running: false, state: "active" }).key).toBe("offline");
    expect(getGroupStatusFromSource({ running: true, state: "idle" }).key).toBe("idle");
    expect(getGroupStatusFromSource(null).key).toBe("offline");
  });

  it("preserves recorded lifecycle when runtime observation is unavailable", () => {
    for (const [lifecycle, key] of [
      ["active", "unknown"],
      ["idle", "unknown"],
      ["paused", "paused"],
      ["stopped", "stop"],
    ] as const) {
      const source = {
        running: true,
        state: "active" as const,
        runtime_status: { lifecycle_state: lifecycle, available: false },
      };
      expect(getGroupStatusFromSource(source).key, JSON.stringify([lifecycle, key])).toBe(key);
      // Only the recorded lifecycle survives; no running state is made up.
      expect(getGroupRuntimeStatus(source), JSON.stringify([lifecycle, key])).toEqual({
        lifecycle_state: lifecycle,
        available: false,
      });
    }
  });
});
