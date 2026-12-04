// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { LedgerEvent } from "../../types";

// Network boundary: the Group's message search, which a task's view reads.
const search = vi.hoisted(() => vi.fn());
vi.mock("../../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api")>()),
  searchChatMessages: search,
}));

import { useChatMessageView } from "./useChatMessageView";

type View = ReturnType<typeof useChatMessageView>;
let view: View;

function message(id: string, text: string, extra: Record<string, unknown> = {}): LedgerEvent {
  return {
    id,
    kind: "chat.message",
    group_id: "g1",
    by: "worker",
    ts: `2026-11-27T00:00:0${id.length}Z`,
    data: { text, to: ["user"], ...extra },
  };
}
const loaded = [
  message("aa", "about T98", {}),
  message("bbb", "lunch?"),
  message("cccc", "on it", { reply_to: "aa" }),
];

function Probe({ taskId, events }: { taskId: string; events: LedgerEvent[] }) {
  view = useChatMessageView({
    selectedGroupId: "g1",
    liveJump: null,
    events,
    streamingEvents: [],
    outboxEntries: [],
    chatWindow: null,
    chatFilter: "all",
    taskId,
    scrollSnapshot: null,
    hasLoadedTail: true,
    hasMoreHistory: true,
    isLoadingHistory: false,
    isChatWindowLoading: false,
    groupDoc: null,
    groupContext: null,
    groupSettings: null,
    actors: [],
    needsActors: false,
  });
  return null;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  search.mockReset();
});

async function mount(taskId: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (task: string, events = loaded) =>
    act(async () => root.render(<Probe taskId={task} events={events} />));
  await render(taskId);
  return { render };
}
const shown = () => view.chatMessages.map((event) => event.id);

it("reports a failed read instead of an empty task", async () => {
  search.mockResolvedValue({ ok: false, error: { message: "down" } });
  await mount("T404");
  expect(view.taskViewError).toBe(true);
  expect(shown()).toEqual([]);
  expect(view.chatEmptyState).toBe("filtered_empty");
});
