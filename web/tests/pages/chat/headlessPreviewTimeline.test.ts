import { describe, expect, it } from "vite-plus/test";

import {
  buildHeadlessPreviewRenderGroups,
  buildHeadlessPreviewTimelineEntries,
} from "../../../src/pages/chat/headlessPreviewTimeline";

describe("buildHeadlessPreviewTimelineEntries", () => {
  it("suppresses reasoning activity rows that duplicate commentary transcript text", () => {
    const entries = buildHeadlessPreviewTimelineEntries({
      previewSessions: [
        {
          actorId: "coder",
          pendingEventId: "evt-1",
          currentStreamId: "commentary-1",
          phase: "streaming",
          streamPhase: "commentary",
          updatedAt: "2025-01-01T00:00:04Z",
          latestText: "I will inspect the runtime output first",
          transcriptBlocks: [
            {
              id: "commentary-1::commentary",
              streamId: "commentary-1",
              streamPhase: "commentary",
              text: "I will inspect the runtime output first",
              updatedAt: "2025-01-01T00:00:04Z",
              completed: false,
              transient: true,
            },
          ],
          activities: [
            {
              id: "reasoning-1",
              kind: "thinking",
              status: "completed",
              summary: "I will inspect the runtime output first",
              raw_item_type: "reasoning",
              ts: "2025-01-01T00:00:03Z",
            },
            {
              id: "tool-1",
              kind: "tool",
              status: "completed",
              summary: "rg -n runtime",
              ts: "2025-01-01T00:00:02Z",
            },
          ],
        },
      ],
    });

    expect(entries.map((entry) => entry.kind)).toEqual(["activity", "message"]);
    expect(entries[0]).toMatchObject({ kind: "activity", activity: { id: "tool-1" } });
    expect(entries[1]).toMatchObject({
      kind: "message",
      text: "I will inspect the runtime output first",
    });
  });

  it("starts a new activity band when the session changes", () => {
    const groups = buildHeadlessPreviewRenderGroups([
      {
        id: "activity:evt-1:tool-1",
        kind: "activity",
        pendingEventId: "evt-1",
        ts: "2025-01-01T00:00:01Z",
        live: false,
        activity: { id: "tool-1", kind: "tool", status: "completed", summary: "scan files" },
      },
      {
        id: "activity:evt-2:tool-2",
        kind: "activity",
        pendingEventId: "evt-2",
        ts: "2025-01-01T00:00:02Z",
        live: true,
        activity: { id: "tool-2", kind: "tool", status: "started", summary: "open patch" },
      },
    ]);

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.kind)).toEqual(["activity-band", "activity-band"]);
    expect(groups[0]?.pendingEventId).toBe("evt-1");
    expect(groups[1]?.pendingEventId).toBe("evt-2");
  });
});
