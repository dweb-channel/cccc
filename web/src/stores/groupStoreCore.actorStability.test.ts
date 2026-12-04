import { describe, expect, it } from "vite-plus/test";

import type { Actor } from "../types";
import { deriveRuntimeStatusFromActors, mergeActorUnreadCounts } from "./groupStoreCore";

describe("actor refresh stability", () => {
  it("preserves array identity when readonly refresh only reuses existing unread counts", () => {
    const previous: Actor[] = [
      {
        id: "claude-1",
        role: "peer",
        runtime: "claude",
        runner: "pty",
        running: true,
        unread_count: 2,
      },
    ];
    const readonlyRefresh: Actor[] = [
      { id: "claude-1", role: "peer", runtime: "claude", runner: "pty", running: true },
    ];

    expect(mergeActorUnreadCounts(readonlyRefresh, previous)).toBe(previous);
  });

  it("does not count running agents while one of them cannot be observed", () => {
    const actors: Actor[] = [
      { id: "t1", runtime: "custom", runner: "pty", running: true },
      {
        id: "c1",
        runtime: "claude",
        runner: "headless",
        effective_working_state: "unknown",
        effective_working_reason: "runtime_owner_unavailable",
        runtime_observation_error: "session owner could not confirm this member",
      },
    ];

    expect(deriveRuntimeStatusFromActors(actors, { lifecycle_state: "active" })).toEqual({
      lifecycle_state: "active",
      available: false,
    });
  });
});
