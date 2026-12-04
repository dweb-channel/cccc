import { describe, expect, it } from "vite-plus/test";

import { buildLiveWorkCards } from "../../../src/pages/chat/liveWorkCards";
import type { Actor, LedgerEvent } from "../../../src/types";

describe("buildLiveWorkCards", () => {
  it("keeps the latest completed headless trace visible when no formal chat message exists", () => {
    const actors: Actor[] = [
      { id: "reviewer", title: "Reviewer", runtime: "claude", runner_effective: "headless" },
      { id: "helper", title: "Helper", runtime: "claude", runner: "headless" },
    ];
    const events: LedgerEvent[] = [
      {
        id: "stream-complete",
        kind: "chat.message",
        ts: "2025-01-02T12:00:00Z",
        by: "reviewer",
        _streaming: false,
        data: {
          stream_id: "stream-complete",
          pending_event_id: "evt-complete",
          stream_phase: "final_answer",
        },
      },
      {
        id: "stream-pending",
        kind: "chat.message",
        ts: "2025-01-02T11:59:00Z",
        by: "helper",
        _streaming: true,
        data: {
          stream_id: "stream-pending",
          pending_event_id: "evt-pending",
          pending_placeholder: true,
        },
      },
    ];

    const cards = buildLiveWorkCards({
      actors,
      events,
      latestActorPreviewByActorId: {},
      latestActorTextByActorId: { reviewer: "Patch applied and verified" },
      latestActorActivitiesByActorId: {
        helper: [{ id: "queued-1", kind: "queued", status: "started", summary: "queued" }],
      },
      replySessionsByPendingEventId: {
        "evt-complete": {
          pendingEventId: "evt-complete",
          actorId: "reviewer",
          currentStreamId: "stream-complete",
          phase: "completed",
          updatedAt: Date.parse("2025-01-02T12:00:00Z"),
        },
        "evt-pending": {
          pendingEventId: "evt-pending",
          actorId: "helper",
          currentStreamId: "stream-pending",
          phase: "pending",
          updatedAt: Date.parse("2025-01-02T12:01:00Z"),
        },
      },
    });

    expect(cards.map((item) => item.actorId)).toEqual(["helper", "reviewer"]);
    expect(cards[0]).toMatchObject({ actorId: "helper", phase: "pending" });
    expect(cards[1]).toMatchObject({
      actorId: "reviewer",
      phase: "completed",
      streamPhase: "final_answer",
      text: "Patch applied and verified",
    });
  });

  it("ignores ledger-backed chat messages when no live session state exists", () => {
    const actors: Actor[] = [
      { id: "reviewer", title: "Reviewer", runtime: "claude", runner_effective: "headless" },
    ];
    const events: LedgerEvent[] = [
      {
        id: "evt-visible",
        kind: "chat.message",
        ts: "2025-01-02T12:05:00Z",
        by: "reviewer",
        data: { text: "Visible reply", stream_id: "stream-visible" },
      },
    ];

    const cards = buildLiveWorkCards({
      actors,
      events,
      latestActorPreviewByActorId: {},
      latestActorTextByActorId: {},
      latestActorActivitiesByActorId: {},
      replySessionsByPendingEventId: {},
    });

    expect(cards).toEqual([]);
  });

  it("carries recent preview sessions through while using the newest session as the active preview", () => {
    const actors: Actor[] = [{ id: "coder", title: "Coder", runtime: "codex", runner: "headless" }];

    const previewSessions = [
      {
        actorId: "coder",
        pendingEventId: "evt-1",
        currentStreamId: "stream-1",
        phase: "completed",
        streamPhase: "final_answer",
        updatedAt: "2025-01-04T00:00:01Z",
        latestText: "Older answer",
        transcriptBlocks: [
          {
            id: "stream-1::final_answer",
            streamId: "stream-1",
            streamPhase: "final_answer",
            text: "Older answer",
            updatedAt: "2025-01-04T00:00:01Z",
            completed: true,
            transient: false,
          },
        ],
        activities: [],
      },
      {
        actorId: "coder",
        pendingEventId: "evt-2",
        currentStreamId: "stream-2",
        phase: "streaming",
        streamPhase: "commentary",
        updatedAt: "2025-01-04T00:00:03Z",
        latestText: "Current work",
        transcriptBlocks: [
          {
            id: "stream-2::commentary",
            streamId: "stream-2",
            streamPhase: "commentary",
            text: "Current work",
            updatedAt: "2025-01-04T00:00:03Z",
            completed: false,
            transient: true,
          },
        ],
        activities: [
          {
            id: "activity-2",
            kind: "tool",
            status: "started",
            summary: "search docs",
            ts: "2025-01-04T00:00:02Z",
          },
        ],
      },
    ];

    const cards = buildLiveWorkCards({
      actors,
      events: [
        {
          id: "stream-2",
          kind: "chat.message",
          ts: "2025-01-04T00:00:03Z",
          by: "coder",
          _streaming: true,
          data: { stream_id: "stream-2", pending_event_id: "evt-2", stream_phase: "commentary" },
        },
      ],
      latestActorPreviewByActorId: { coder: previewSessions[1] },
      previewSessionsByActorId: { coder: previewSessions },
      latestActorTextByActorId: { coder: "Current work" },
      latestActorActivitiesByActorId: {
        coder: [
          {
            id: "activity-2",
            kind: "tool",
            status: "started",
            summary: "search docs",
            ts: "2025-01-04T00:00:02Z",
          },
        ],
      },
      replySessionsByPendingEventId: {
        "evt-2": {
          pendingEventId: "evt-2",
          actorId: "coder",
          currentStreamId: "stream-2",
          phase: "streaming",
          updatedAt: Date.parse("2025-01-04T00:00:03Z"),
        },
      },
    });

    expect(cards).toHaveLength(1);
    expect(cards[0]?.text).toBe("Current work");
    expect(cards[0]?.pendingEventId).toBe("evt-2");
    expect(cards[0]?.previewSessions?.map((session) => session.pendingEventId)).toEqual([
      "evt-1",
      "evt-2",
    ]);
  });
});
