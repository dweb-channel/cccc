// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useTaskViewStore } from "../features/taskView/taskViewStore";
import * as api from "../services/api";
import { useComposerStore, useGroupStore, useUIStore } from "../stores";
import { useChatTab } from "./useChatTab";
import type { Actor } from "../types";

// Boundary: the HTTP helpers; the hook's own send state runs for real.
vi.mock("../services/api", () => ({
  sendMessage: vi.fn(),
  replyMessage: vi.fn(),
  sendCrossGroupMessage: vi.fn(),
  searchChatMessages: vi.fn(),
  fetchTasksByIds: vi.fn(),
  fetchMessageWindow: vi.fn(),
}));
vi.mock("./useSlashCommandState", () => ({
  useSlashCommandState: () => ({ items: [], loading: false }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
// A runtime that gets queued reply placeholders, so a replayed send can be checked for them.
const actors = [{ id: "codex-1", runtime: "codex", role: "foreman", enabled: true } as Actor];
let root: Root;
let host: HTMLDivElement;
let chat: ReturnType<typeof useChatTab>;
function Harness() {
  const selectedGroupId = useGroupStore((s) => s.selectedGroupId);
  chat = useChatTab({
    selectedGroupId,
    selectedGroupRunning: false,
    actors,
    recipientActors: actors,
  });
  return null;
}

const lost = { ok: false as const, error: { code: "NETWORK_ERROR", message: "connection reset" } };
const accepted = (clientId: string) => ({
  ok: true as const,
  result: {
    event: {
      id: "event-1",
      kind: "chat.message",
      ts: "2026-11-04T00:00:00Z",
      by: "user",
      group_id: "g-a",
      data: { text: "ship it", client_id: clientId },
    },
  },
});
const clientIds = () => vi.mocked(api.sendMessage).mock.calls.map((call) => call[5]);
async function send(text?: string) {
  if (text !== undefined) await act(async () => useComposerStore.getState().setComposerText(text));
  await act(async () => {
    await chat.sendMessage();
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(api.searchChatMessages).mockResolvedValue({
    ok: true,
    result: { events: [], count: 0, has_more: false },
  });
  vi.mocked(api.fetchTasksByIds).mockResolvedValue({
    ok: true,
    result: { tasks: [], tasksVersion: "fixture" },
  });
  useTaskViewStore.getState().close();
  useComposerStore.setState({ ...useComposerStore.getInitialState() });
  useGroupStore.setState({
    selectedGroupId: "g-a",
    groups: [],
    groupDoc: null,
    groupSettings: null,
    groupContext: null,
    chatByGroup: {},
  });
  useUIStore.setState({ chatSessions: {}, busy: "", errorMsg: "", notice: null });
  useComposerStore.getState().switchGroup(null, "g-a");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<Harness />);
  });
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  useTaskViewStore.getState().close();
});

const acceptedText =
  (text: string) =>
  (...args: unknown[]) =>
    Promise.resolve({
      ok: true as const,
      result: {
        event: {
          id: `event-${text}`,
          kind: "chat.message",
          ts: "2026-11-04T00:00:00Z",
          by: "user",
          group_id: "g-a",
          data: { text, client_id: String(args[5]) },
        },
      },
    });

it("sends from a task's view without adding a task reference, then starts the next draft", async () => {
  vi.mocked(api.sendMessage).mockImplementation(acceptedText("T7 from the task"));
  await act(async () => useTaskViewStore.getState().open("g-a", "T7", "Ship it"));
  expect(useComposerStore.getState().composerText).toBe("taskViewPrefill");
  expect(chat.prefixOnlyDraft).toBe(true);

  await send("T7 from the task");
  expect(vi.mocked(api.sendMessage).mock.calls[0][6]).toEqual([]);
  expect(useComposerStore.getState().composerText).toBe("taskViewPrefill");
  expect(useUIStore.getState().notice).toBeFalsy();
});

it("keeps an edited prefix and clears an untouched one when the view ends", async () => {
  await act(async () => useTaskViewStore.getState().open("g-a", "T7"));
  expect(useComposerStore.getState().composerText).toBe("taskViewPrefill");
  await act(async () => useTaskViewStore.getState().close());
  expect(useComposerStore.getState().composerText).toBe("");

  await act(async () => useTaskViewStore.getState().open("g-a", "T7"));
  // Deleting the prefix and typing it again still makes the draft the user's.
  await act(async () => useComposerStore.getState().setComposerText(""));
  await act(async () => useComposerStore.getState().setComposerText("taskViewPrefill"));
  expect(chat.prefixOnlyDraft).toBe(false);
  await act(async () => useTaskViewStore.getState().close());
  expect(useComposerStore.getState().composerText).toBe("taskViewPrefill");
});

it("keeps a failed attachment draft's untouched prefix owned by the task", async () => {
  const file = new File(["notes"], "notes.txt", { type: "text/plain" });
  vi.mocked(api.sendMessage).mockResolvedValueOnce(lost);
  await act(async () => useTaskViewStore.getState().open("g-a", "T7"));
  await act(async () => useComposerStore.getState().setComposerFiles([file]));

  await send();

  expect(useComposerStore.getState().composerFiles).toEqual([file]);
  expect(useComposerStore.getState().composerText).toBe("taskViewPrefill");
  expect(chat.prefixOnlyDraft).toBe(true);
  await act(async () => useComposerStore.getState().setComposerFiles([]));
  await send();
  expect(clientIds()).toHaveLength(1);
  await act(async () => useTaskViewStore.getState().close());
  expect(useComposerStore.getState().composerText).toBe("");
});

it.each(["ordinary chat", "another task"])(
  "restores files to %s after leaving the original task",
  async (target) => {
    const file = new File(["notes"], "notes.txt", { type: "text/plain" });
    let finish!: (response: typeof lost) => void;
    vi.mocked(api.sendMessage).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    await act(async () => useTaskViewStore.getState().open("g-a", "T7"));
    await act(async () => useComposerStore.getState().setComposerFiles([file]));
    let sending!: Promise<void>;
    await act(async () => {
      sending = chat.sendMessage();
    });
    await act(async () => {
      useGroupStore.setState({ selectedGroupId: "g-b" });
      useComposerStore.getState().switchGroup("g-a", "g-b");
      useComposerStore.getState().setComposerText("a draft in Group B");
    });
    await act(async () => {
      finish(lost);
      await sending;
    });
    expect(useComposerStore.getState().composerText).toBe("a draft in Group B");
    const failed = useComposerStore.getState().failedSendsByGroup["g-a"][0];
    expect(failed.taskPrefillId).toBe("T7");

    await act(async () => {
      useGroupStore.setState({ selectedGroupId: "g-a" });
      useComposerStore.getState().switchGroup("g-b", "g-a");
    });
    if (target === "another task") {
      await act(async () => useTaskViewStore.getState().open("g-a", "T8"));
      await act(async () => useComposerStore.getState().setComposerText(""));
    }
    await act(async () => {
      expect(useComposerStore.getState().restoreFailedSend("g-a", failed.id)).toBe(true);
    });
    expect(useComposerStore.getState().composerText).toBe("");
    expect(useComposerStore.getState().composerFiles).toEqual([file]);
    expect(useComposerStore.getState().retryCandidate).toBeNull();
    expect(useComposerStore.getState().drafts["g-b"]?.composerText).toBe("a draft in Group B");
  },
);

it("takes back an untouched prefix when a message's context window covers the task's view", async () => {
  // The window's read stays pending: the window is on screen while it loads.
  vi.mocked(api.fetchMessageWindow).mockReturnValue(new Promise(() => {}));
  vi.mocked(api.sendMessage).mockImplementation(acceptedText("from the window"));
  await act(async () => useTaskViewStore.getState().open("g-a", "T7"));
  expect(useComposerStore.getState().composerText).toBe("taskViewPrefill");
  await act(async () => {
    void useGroupStore.getState().openChatWindow("g-a", "unrelated-event");
  });
  expect(useComposerStore.getState().composerText).toBe("");
  expect(chat.prefixOnlyDraft).toBe(false);

  // What the user types there is sent as written. Sending closes the window, which shows the
  // task's view again, so the next empty draft starts with the task's number once more.
  await send("from the window");
  expect(vi.mocked(api.sendMessage).mock.calls[0][1]).toBe("from the window");
  expect(useGroupStore.getState().chatByGroup["g-a"]?.chatWindow).toBeFalsy();
  expect(useComposerStore.getState().composerText).toBe("taskViewPrefill");
});

it.each([
  { eventId: "connect-event", by: "another peer", text: "", connectInstanceId: "remote" },
  { eventId: "cross-group-event", by: "g-other::peer", text: "" },
])("adds no task reference to a reply to $eventId from a task's view", async (target) => {
  vi.mocked(api.replyMessage).mockResolvedValueOnce(lost);
  await act(async () => {
    useTaskViewStore.getState().open("g-a", "T7");
    useComposerStore.getState().setReplyToText("");
    useComposerStore.getState().setReplyTarget(target);
  });
  await send("reply to the source");
  expect(vi.mocked(api.replyMessage).mock.calls[0][6]).toEqual([]);
});

it("resends an unchanged draft after a lost response under the same client ID", async () => {
  vi.mocked(api.sendMessage)
    .mockResolvedValueOnce(lost)
    .mockImplementationOnce(async (...args) => accepted(String(args[5])));
  await send("ship it");
  expect(useComposerStore.getState().composerText).toBe("ship it");
  await send();
  const [first, retry] = clientIds();
  expect(first).toMatch(/^local_/);
  // The daemon returns the message it already accepted under this ID instead of a second one.
  expect(retry).toBe(first);
  expect(useComposerStore.getState().composerText).toBe("");
});

it("treats an edited draft or a later message as new", async () => {
  vi.mocked(api.sendMessage)
    .mockResolvedValueOnce(lost)
    .mockImplementation(async (...args) => accepted(String(args[5])));
  await send("ship it");
  await send("ship it today");
  await send("ship it today");
  const [failed, edited, later] = clientIds();
  expect(edited).not.toBe(failed);
  expect(later).not.toBe(edited);
});

it("does not reuse the ID when a remote reply changes its parent", async () => {
  const target = {
    eventId: "event-0",
    by: "peer-1",
    text: "question",
    remoteDstGroupId: "g-remote",
    remoteDstTo: ["peer-x"],
  };
  vi.mocked(api.sendCrossGroupMessage)
    .mockResolvedValueOnce(lost)
    .mockResolvedValue({ ok: true, result: {} });
  await act(async () => useComposerStore.getState().setReplyTarget(target));
  await send("answer");
  await act(async () =>
    useComposerStore.getState().setReplyTarget({ ...target, eventId: "event-1" }),
  );
  await send();
  const [failed, retried] = vi
    .mocked(api.sendCrossGroupMessage)
    .mock.calls.map((call) => (call[6] as { clientId?: string } | undefined)?.clientId);
  expect(failed).toMatch(/^local_/);
  expect(retried).not.toBe(failed);
});

it("keeps a real stream that arrives before the duplicate response", async () => {
  let finish!: (value: ReturnType<typeof accepted> & { result: { duplicate: boolean } }) => void;
  vi.mocked(api.sendMessage)
    .mockResolvedValueOnce(lost)
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  await send("ship it");
  let pending!: Promise<void>;
  await act(async () => {
    pending = chat.sendMessage();
    await Promise.resolve();
  });
  await act(async () =>
    useGroupStore
      .getState()
      .promoteStreamingEventToStream("codex-1", "event-1", "real-stream", "g-a"),
  );
  const response = accepted(String(clientIds()[0]));
  await act(async () => {
    finish({ ...response, result: { ...response.result, duplicate: true } });
    await pending;
  });
  const streaming = useGroupStore.getState().chatByGroup["g-a"]?.streamingEvents ?? [];
  expect(
    streaming.some((event) => (event.data as { stream_id?: string })?.stream_id === "real-stream"),
  ).toBe(true);
});
