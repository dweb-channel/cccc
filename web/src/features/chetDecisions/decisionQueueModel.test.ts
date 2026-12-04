import { describe, expect, it } from "vite-plus/test";
import type { LedgerEvent } from "../../types";
import { buildDecisionQueue } from "./decisionQueueModel";

const NOW = Date.parse("2026-11-28T00:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const asked = (id: string, daysAgo: number | null): LedgerEvent => ({
  id,
  kind: "chat.message",
  by: "worker",
  ts: daysAgo === null ? "not a time" : new Date(NOW - daysAgo * DAY).toISOString(),
  data: { text: id },
});
const page = (groupId: string, events: LedgerEvent[]) => ({
  groupId,
  groupTitle: groupId.toUpperCase(),
  events,
});

describe("the decision queue", () => {
  it("never hides a question whose time cannot be read behind the stale ones", () => {
    const [first] = buildDecisionQueue(
      [page("a", [asked("old", 40), asked("undated", null)])],
      NOW,
    );
    expect(first).toMatchObject({ stale: false, ageDays: null });
    expect(first!.event.id).toBe("undated");
  });

  it("lists a question once per Group, and keeps the same ID apart across Groups", () => {
    const queue = buildDecisionQueue(
      [page("a", [asked("q", 1), asked("q", 1)]), page("b", [asked("q", 2)])],
      NOW,
    );
    expect(queue.map((item) => item.groupId)).toEqual(["a", "b"]);
  });
});
