import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as api from "../../services/api";
import type { LedgerEvent } from "../../types";
import type { GroupChatBucket } from "../../stores/groupStoreCore";
import { reconcileLedgerTail } from "./reconcileLedgerTail";

const testState = vi.hoisted(() => ({
  chatByGroup: {} as Record<
    string,
    Pick<GroupChatBucket, "events"> & Partial<Pick<GroupChatBucket, "senderHistory" | "chatWindow">>
  >,
  setEvents: vi.fn(),
  setHasMoreHistory: vi.fn(),
  promoteStreamingEventsByPrefix: vi.fn(),
  mergeEventStatuses: vi.fn(),
}));

vi.mock("../../services/api", () => ({
  fetchLedgerBoundary: vi.fn(),
  fetchLedgerStatuses: vi.fn(),
  fetchLedgerTail: vi.fn(),
  searchChatMessages: vi.fn(),
}));

vi.mock("../../stores", () => ({ useGroupStore: { getState: () => testState } }));

vi.mock("../../utils/chatOutboxReconciliation", () => ({
  reconcileCanonicalOutboxEvent: (event: LedgerEvent) => ({ event, clientId: "" }),
  completeCanonicalOutboxReconciliation: vi.fn(),
}));

function event(id: string, kind = "chat.message"): LedgerEvent {
  return {
    v: 1,
    id,
    ts: "2026-08-26T00:00:00Z",
    kind,
    group_id: "g-test",
    scope_key: "",
    by: "user",
    data: { text: id },
  } as LedgerEvent;
}

describe("reconcileLedgerTail", () => {
  const fetchBoundary = vi.mocked(api.fetchLedgerBoundary);
  const fetchStatuses = vi.mocked(api.fetchLedgerStatuses);
  const fetchTail = vi.mocked(api.fetchLedgerTail);
  const searchMessages = vi.mocked(api.searchChatMessages);

  beforeEach(() => {
    vi.clearAllMocks();
    testState.chatByGroup = { "g-test": { events: [event("anchor")] } };
    testState.setEvents.mockImplementation((events: LedgerEvent[], groupId: string) => {
      testState.chatByGroup[groupId] = { ...testState.chatByGroup[groupId], events };
    });
    fetchStatuses.mockResolvedValue({ ok: true, result: { statuses: {} } });
  });

  it("falls back to a fresh bounded snapshot when the saved cursor no longer exists", async () => {
    fetchBoundary.mockResolvedValue({
      ok: true,
      result: { events: [event("latest-fact", "actor.activity")], has_more: true, count: 1 },
    });
    searchMessages.mockResolvedValue({
      ok: false,
      error: { code: "event_not_found", message: "cursor expired" },
    });
    fetchTail.mockResolvedValue({
      ok: true,
      result: { events: [event("tail-1"), event("tail-2")], has_more: true, count: 2 },
    });

    const reconciled = vi.fn();
    const cursor = await reconcileLedgerTail("g-test", () => true, "expired", reconciled);

    expect(cursor).toBe("latest-fact");
    expect(testState.setHasMoreHistory).toHaveBeenCalledWith(true, "g-test");
    expect(testState.chatByGroup["g-test"].events.map((item) => item.id)).toContain("tail-2");
    expect(reconciled.mock.calls[0][1]).toEqual([]);
  });

  it("refreshes receipts for sender-only rows as well as the raw reconnect tail", async () => {
    testState.chatByGroup["g-test"].senderHistory = {
      key: "filter",
      senders: ["user"],
      events: [event("private-old"), event("anchor")],
      messageRevision: 0,
      receiptRevision: 0,
    };
    fetchBoundary.mockResolvedValue({
      ok: true,
      result: { events: [event("anchor")], has_more: true, count: 1 },
    });
    await reconcileLedgerTail("g-test", () => true, "anchor");
    expect(fetchStatuses).toHaveBeenCalledWith("g-test", ["anchor", "private-old"]);
  });
});
