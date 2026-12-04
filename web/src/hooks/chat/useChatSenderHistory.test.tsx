// @vitest-environment happy-dom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import * as api from "../../services/api";
import { fetchLedgerStatuses, searchChatMessages } from "../../services/api";
import type { LedgerEvent } from "../../types";
import { useGroupStore } from "../../stores";
import { EMPTY_CHAT_BUCKET } from "../../stores/groupStoreCore";
import { groupViewCache, loadGroupInFlight } from "../../stores/groupStoreCore";

import { useChatSenderHistory } from "./useChatSenderHistory";

vi.mock("../../services/api", () => ({
  searchChatMessages: vi.fn(),
  fetchLedgerStatuses: vi.fn(),
  fetchLedgerTail: vi.fn(),
  fetchLedgerBoundary: vi.fn(),
  fetchGroup: vi.fn(),
  fetchActors: vi.fn(),
  fetchContext: vi.fn(),
  fetchSettings: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let host: HTMLDivElement;
let history: ReturnType<typeof useChatSenderHistory>;
const message = (id: string, by = "leader", text = id): LedgerEvent => ({
  id,
  by,
  kind: "chat.message",
  group_id: "a",
  ts: `2026-10-15T00:00:${id.padStart(2, "0")}Z`,
  data: { text },
});
const page = (events: LedgerEvent[], has_more = false) => ({
  ok: true as const,
  result: { events, has_more, count: events.length },
});
function Harness({
  group = "a",
  senders = ["leader"],
}: {
  group?: string;
  senders?: string[];
  live?: LedgerEvent[];
}) {
  history = useChatSenderHistory(group, senders);
  return null;
}
async function render(props: Parameters<typeof Harness>[0] = {}, strict = false) {
  await act(async () => {
    if (props.live) useGroupStore.getState().setEvents(props.live, props.group ?? "a");
    root.render(
      strict ? (
        <StrictMode>
          <Harness {...props} />
        </StrictMode>
      ) : (
        <Harness {...props} />
      ),
    );
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  groupViewCache.clear();
  loadGroupInFlight.clear();
  useGroupStore.setState({ selectedGroupId: "a", chatByGroup: { a: { ...EMPTY_CHAT_BUCKET } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(searchChatMessages).mockResolvedValue(page([]));
  vi.mocked(fetchLedgerStatuses).mockResolvedValue({ ok: true, result: { statuses: {} } });
  vi.mocked(api.fetchGroup).mockImplementation(() => new Promise(() => {}));
  vi.mocked(api.fetchActors).mockResolvedValue({ ok: true, result: { actors: [] } });
  const unused = { ok: false as const, error: { code: "unused", message: "Unused test read" } };
  vi.mocked(api.fetchContext).mockResolvedValue(unused);
  vi.mocked(api.fetchSettings).mockResolvedValue(unused);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("reads authoritative status when the Mail cursor belongs to an excluded sender", async () => {
  const mail = {
    ...message("10"),
    data: { text: "private mail", message_mode: "mail" as const },
    _read_status: { worker: false },
  };
  vi.mocked(searchChatMessages).mockResolvedValue(page([mail]));
  vi.mocked(fetchLedgerStatuses).mockResolvedValue({
    ok: true,
    result: { statuses: { "10": { read_status: { worker: true } } } },
  });
  await render({ live: [message("59", "other")] });
  await act(async () => useGroupStore.getState().updateReadStatus("59", "worker", "a"));
  expect(history.events[0]._read_status).toEqual({ worker: true });
  expect(fetchLedgerStatuses).toHaveBeenCalledWith("a", ["10"], { noCache: true });
  await act(async () => useGroupStore.getState().updateReadStatus("60", "worker", "a"));
  expect(fetchLedgerStatuses).toHaveBeenCalledTimes(1);
});

it("does not infer read state or apply a departed Group's receipt response", async () => {
  const mail = {
    ...message("10"),
    data: { text: "private mail", message_mode: "mail" as const },
    _read_status: { worker: false },
  };
  vi.mocked(searchChatMessages).mockResolvedValue(page([mail]));
  vi.mocked(fetchLedgerStatuses).mockResolvedValueOnce({
    ok: true,
    result: { statuses: { "10": { read_status: { worker: false } } } },
  });
  await render();
  await act(async () => useGroupStore.getState().updateReadStatus("outside", "worker", "a"));
  expect(history.events[0]._read_status).toEqual({ worker: false });
  let resolve!: (value: Awaited<ReturnType<typeof fetchLedgerStatuses>>) => void;
  vi.mocked(fetchLedgerStatuses).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  await act(async () => useGroupStore.getState().updateReadStatus("outside-new", "worker", "a"));
  await render({ group: "b" });
  await act(async () =>
    resolve({ ok: true, result: { statuses: { "10": { read_status: { worker: true } } } } }),
  );
  expect(history.events[0]._read_status).toEqual({ worker: false });
  expect(useGroupStore.getState().chatByGroup.a.senderHistory).toBeNull();
});

it("includes new messages when the initial raw tail hydrates after the sender query", async () => {
  const known = message("40");
  const rollback = { ...message("60"), ts: "2026-10-14T00:00:00Z" };
  vi.mocked(searchChatMessages).mockImplementation(async (_group, _q, options) =>
    options?.after ? page([rollback]) : page([known], true),
  );
  await render();
  await act(async () => useGroupStore.getState().setEvents([message("01"), known, rollback], "a"));
  expect(history.events.map((event) => event.id)).toEqual(["40", "60"]);
});

it("reconciles a delayed loadGroup tail through the actual hydration path", async () => {
  let resolveTail!: (value: ReturnType<typeof page>) => void;
  vi.mocked(api.fetchLedgerTail).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolveTail = done;
      }),
  );
  vi.mocked(searchChatMessages).mockImplementation(async (_group, _q, options) =>
    page(options?.after ? [message("60")] : [message("40")], !options?.after),
  );
  await render();
  await act(async () => {
    void useGroupStore.getState().loadGroup("a");
  });
  await act(async () => {
    resolveTail(page([message("40"), message("60")]));
  });
  expect(useGroupStore.getState().chatByGroup.a.events.map((event) => event.id)).toEqual([
    "40",
    "60",
  ]);
  expect(history.events.map((event) => event.id)).toEqual(["40", "60"]);
});

it("keeps older pages reachable when the first matching burst follows an empty query", async () => {
  const rows = Array.from({ length: 60 }, (_, i) => message(`new-${i}`));
  vi.mocked(searchChatMessages)
    .mockResolvedValueOnce(page([]))
    .mockImplementation(async (_group, _q, options) =>
      options?.before ? page(rows.slice(0, 10)) : page(rows.slice(10), true),
    );
  await render();
  expect(history.hasMore).toBe(false);
  await act(async () => useGroupStore.getState().appendEvent(rows.at(-1)!, "a"));
  expect(history.events).toHaveLength(50);
  expect(history.hasMore).toBe(true);
  await act(async () => {
    await history.loadMore();
  });
  expect(history.events.map((event) => event.id)).toEqual(rows.map((event) => event.id));
});

it("ignores a departed Group's delayed forward response", async () => {
  let resolveForward!: (value: ReturnType<typeof page>) => void;
  vi.mocked(searchChatMessages).mockImplementation(async (group, _q, options) => {
    if (options?.after)
      return new Promise((done) => {
        resolveForward = done;
      });
    return page([message(group === "a" ? "40" : "70")]);
  });
  await render();
  await act(async () => useGroupStore.getState().appendEvent(message("60"), "a"));
  const signal = vi.mocked(searchChatMessages).mock.calls.at(-1)?.[3]?.signal;
  await render({ group: "b" });
  await act(async () => {
    resolveForward(page([message("60")]));
  });
  expect(signal?.aborted).toBe(true);
  expect(history.events.map((event) => event.id)).toEqual(["70"]);
  expect(useGroupStore.getState().chatByGroup.a.senderHistory).toBeNull();
});

it("retries only failed receipt hydration after accepting an older page", async () => {
  const mail = (id: string): LedgerEvent => ({
    ...message(id),
    data: { message_mode: "mail", text: "Mail" },
    _read_status: { worker: false },
  });
  let resolveOlder!: (value: ReturnType<typeof page>) => void;
  vi.mocked(searchChatMessages)
    .mockResolvedValueOnce(page([mail("40")], true))
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolveOlder = done;
        }),
    );
  vi.mocked(fetchLedgerStatuses)
    .mockResolvedValueOnce({ ok: false, error: { code: "offline", message: "offline" } })
    .mockResolvedValueOnce({
      ok: true,
      result: { statuses: { "10": { read_status: { worker: true } } } },
    });
  await render();
  let pending!: Promise<void | false>;
  await act(async () => {
    pending = history.loadMore();
  });
  await act(async () => useGroupStore.getState().updateReadStatus("40", "worker", "a"));
  await act(async () => {
    resolveOlder(page([mail("10")]));
    await pending;
  });
  expect(history.error).toBe("offline");
  expect(history.events).toHaveLength(2);
  await act(async () => {
    await history.loadMore();
  });
  expect(history.error).toBe("");
  expect(history.events[0]._read_status).toEqual({ worker: true });
  expect(searchChatMessages).toHaveBeenCalledTimes(2);
  expect(fetchLedgerStatuses).toHaveBeenCalledTimes(2);
});

it("does not mix a stale snapshot waiting_reason onto a newer live receipt", async () => {
  const row = (id: string): LedgerEvent => ({
    ...message(id),
    data: { text: "ping", message_mode: "mail", to: ["worker"] },
    _read_status: { worker: false },
    _obligation_status: {
      worker: { replied: false, reply_requested: false, cancelled: false, delivery_state: "" },
    },
  });
  let resolveOlder!: (value: ReturnType<typeof page>) => void;
  let resolveStatus!: (value: Awaited<ReturnType<typeof fetchLedgerStatuses>>) => void;
  vi.mocked(searchChatMessages)
    .mockResolvedValueOnce(page([row("40")], true))
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolveOlder = done;
        }),
    );
  vi.mocked(fetchLedgerStatuses).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolveStatus = done;
      }),
  );
  await render();
  let pending!: Promise<void | false>;
  await act(async () => {
    pending = history.loadMore();
  });
  await act(async () => useGroupStore.getState().updateReadStatus("40", "worker", "a"));
  await act(async () => {
    resolveOlder(page([row("10")]));
  });
  // A live terminal failure arrives before the older paused snapshot returns.
  await act(async () => {
    useGroupStore
      .getState()
      .updateObligationStatus(
        "10",
        {
          actorId: "worker",
          deliveryState: "failed",
          deliveryReason: "scope missing",
          deliveryEvidence: undefined,
          waitingReason: undefined,
        },
        "a",
      );
    resolveStatus({
      ok: true,
      result: {
        statuses: {
          "10": {
            obligation_status: {
              worker: {
                replied: false,
                reply_requested: false,
                cancelled: false,
                delivery_state: "",
                waiting_reason: "group_paused",
              },
            },
          },
        },
      },
    });
    await pending;
  });
  expect(history.events[0]._obligation_status?.worker).toMatchObject({
    delivery_state: "failed",
    delivery_reason: "scope missing",
    delivery_evidence: undefined,
    waiting_reason: undefined,
  });
});
