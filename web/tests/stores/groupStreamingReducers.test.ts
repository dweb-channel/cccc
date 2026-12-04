import { describe, expect, it } from "vite-plus/test";

import {
  removeStreamingEventPatch,
  type StreamingChatBucket,
} from "../../src/stores/groupStreamingReducers";

function makeBucket(overrides?: Partial<StreamingChatBucket>): StreamingChatBucket {
  return {
    events: [],
    streamingEvents: [],
    streamingTextByStreamId: {},
    streamingActivitiesByStreamId: {},
    replySessionsByPendingEventId: {},
    pendingEventIdByStreamId: {},
    ...overrides,
  };
}

describe("removeStreamingEventPatch", () => {
  it("clears stale stream caches even when the streaming row is already gone", () => {
    const bucket = makeBucket({
      streamingTextByStreamId: { "s-stale": "partial text" },
      streamingActivitiesByStreamId: {
        "s-stale": [
          {
            id: "activity-1",
            kind: "thinking",
            status: "started",
            summary: "investigate",
            ts: "2026-04-06T08:00:00.000Z",
          },
        ],
      },
      replySessionsByPendingEventId: {
        "evt-1": {
          pendingEventId: "evt-1",
          actorId: "coder",
          currentStreamId: "s-stale",
          phase: "streaming",
          updatedAt: Date.parse("2026-04-06T08:00:00.000Z"),
        },
      },
      pendingEventIdByStreamId: { "s-stale": "evt-1" },
    });

    const patch = removeStreamingEventPatch(bucket, "s-stale");

    expect(patch).not.toBeNull();
    expect(patch?.streamingTextByStreamId || {}).not.toHaveProperty("s-stale");
    expect(patch?.streamingActivitiesByStreamId || {}).not.toHaveProperty("s-stale");
    expect(patch?.pendingEventIdByStreamId || {}).not.toHaveProperty("s-stale");
    expect(patch?.replySessionsByPendingEventId || {}).not.toHaveProperty("evt-1");
  });
});
