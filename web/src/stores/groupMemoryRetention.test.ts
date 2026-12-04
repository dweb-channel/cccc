import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  buildChatBucketPatch,
  EMPTY_CHAT_BUCKET,
  ensureGroupChatBucket,
  getCachedGroupView,
  groupViewCache,
  saveGroupView,
  type GroupChatBucket,
  type GroupStateSnapshot,
} from "./groupStoreCore";

import {
  completeStreamingEventsForActorPatch,
  upsertStreamingEventPatch,
} from "./groupStreamingReducers";

function state(chatByGroup: Record<string, GroupChatBucket>): GroupStateSnapshot {
  return {
    groups: [],
    selectedGroupId: "active",
    chatByGroup,
    groupDoc: null,
    actors: [],
    groupContext: null,
    groupSettings: null,
    groupPresentation: null,
  };
}

describe("group memory retention", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    groupViewCache.clear();
  });
  afterEach(() => {
    groupViewCache.clear();
    vi.useRealTimers();
  });

  it("does not extend a snapshot lifetime merely by reading it", () => {
    saveGroupView("old", {});
    vi.advanceTimersByTime(299_000);
    expect(getCachedGroupView("old")).not.toBeNull();
    vi.advanceTimersByTime(1001);
    expect(groupViewCache.has("old")).toBe(false);

    // A suspended tab can pass its deadline before its expiry timer gets to run.
    saveGroupView("suspended", {});
    vi.setSystemTime(Date.now() + 300_001);
    expect(getCachedGroupView("suspended")).toBeNull();
    expect(groupViewCache.has("suspended")).toBe(false);
  });

  it("evicts completed output after real streaming lifecycle transitions", () => {
    let buckets: Record<string, GroupChatBucket> = {};
    for (let i = 0; i < 20; i++) {
      const gid = `g${i}`;
      buckets = ensureGroupChatBucket(buckets, gid);
      const started = upsertStreamingEventPatch(buckets[gid], gid, {
        id: `event${i}`,
        kind: "chat.message",
        by: "actor",
        _streaming: true,
        data: { stream_id: `stream${i}`, pending_event_id: `pending${i}`, text: "output" },
      });
      buckets = buildChatBucketPatch(state(buckets), gid, started!)!.chatByGroup!;
      const completed = completeStreamingEventsForActorPatch(buckets[gid], "actor");
      buckets = buildChatBucketPatch(state(buckets), gid, completed!)!.chatByGroup!;
    }
    expect(Object.keys(buckets)).toHaveLength(8);
    expect(buckets.g0).toBeUndefined();
    expect(buckets.g19.streamingEvents[0]._streaming).toBe(false);
    expect(buckets.g19.replySessionsByPendingEventId.pending19.phase).toBe("completed");
  });

  it("retains pending and streaming reply sessions while evicting older conversations", () => {
    const phases = ["pending", "streaming"] as const;
    const retained = phases.map((phase) => {
      let buckets: Record<string, GroupChatBucket> = {
        waiting: {
          ...EMPTY_CHAT_BUCKET,
          replySessionsByPendingEventId: {
            pending: { pendingEventId: "pending", actorId: "actor", phase, updatedAt: Date.now() },
          },
        },
      };
      for (let i = 0; i < 20; i++) buckets = ensureGroupChatBucket(buckets, `g${i}`);
      return [
        buckets.waiting.replySessionsByPendingEventId.pending.phase,
        Object.keys(buckets).length,
      ];
    });
    expect(retained).toEqual(phases.map((phase) => [phase, 8]));
  });
});
