import { expect, it } from "vite-plus/test";
import type { HeadlessPreviewSession, LedgerEvent } from "../../types";
import { projectUnboundTrace } from "./unboundTraceProjection";

const old: HeadlessPreviewSession = {
  actorId: "a",
  pendingEventId: "old-request",
  currentStreamId: "old-stream",
  phase: "completed",
  streamPhase: "",
  updatedAt: "2026-01-01T00:00:00Z",
  latestText: "old",
  activities: [],
  transcriptBlocks: [
    {
      id: "old",
      streamId: "old-stream",
      streamPhase: "",
      text: "old",
      updatedAt: "2026-01-01T00:00:00Z",
      completed: true,
      transient: false,
    },
  ],
};
const row = (
  actor: string,
  group: string,
  id: string,
  ts: string,
  data: Record<string, unknown> = {},
): LedgerEvent => ({
  by: actor,
  group_id: group,
  ts,
  _streaming: true,
  data: { stream_id: id, text: "hello", _headless_text_started_at: ts, ...data },
});

it("ignores rows without text, headless metadata, stream identity, or with a reply binding", () => {
  const rows = [
    row("a", "g", "empty", "2026-01-01T00:00:01Z", { text: "" }),
    row("a", "g", "ordinary", "2026-01-01T00:00:02Z", { _headless_text_started_at: undefined }),
    row("a", "g", "", "2026-01-01T00:00:03Z"),
    row("a", "g", "pending", "2026-01-01T00:00:04Z", { pending_event_id: "request" }),
    row("a", "g", "reply", "2026-01-01T00:00:05Z", { reply_to: "request" }),
    row("a", "g", "old-stream", "2026-01-01T00:00:06Z"),
  ];
  expect(projectUnboundTrace("g", "a", rows, [old])).toBeNull();
});
