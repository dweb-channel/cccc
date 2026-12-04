// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import * as api from "../services/api";
import { PendingPageWorkUnloadGuard } from "../components/app/PendingPageWorkUnloadGuard";
import { useComposerStore, useGroupStore, useUIStore } from "../stores";
import { usePendingPageWork } from "../stores/usePendingPageWork";
import { useChatTab } from "./useChatTab";
import type { Actor } from "../types";

// Boundary: the HTTP helpers; the hook's own send guards and routing run for real.
vi.mock("../services/api", () => ({
  sendMessage: vi.fn(),
  replyMessage: vi.fn(),
  sendCrossGroupMessage: vi.fn(),
  useGroupCapability: vi.fn(),
}));
vi.mock("./useSlashCommandState", () => ({
  useSlashCommandState: () => ({
    slashCommands: [
      {
        name: "install",
        command: "/install",
        capabilityId: "skill:cccc:install",
        sourceType: "builtin_command",
      },
      {
        name: "lookup",
        command: "/lookup",
        capabilityId: "tool:lookup",
        toolName: "lookup",
        sourceType: "dynamic_tool",
      },
    ],
    refreshSlashCommands: async () => {},
  }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const actors = [{ id: "peer-1", runtime: "custom", role: "peer", enabled: false } as Actor];
let recipientActors = actors;
let root: Root;
let host: HTMLDivElement;
let chat: ReturnType<typeof useChatTab>;
function ChatHarness() {
  const selectedGroupId = useGroupStore((s) => s.selectedGroupId);
  chat = useChatTab({ selectedGroupId, selectedGroupRunning: false, actors, recipientActors });
  return null;
}
function Harness({ showChat = true }: { showChat?: boolean }) {
  return (
    <>
      <PendingPageWorkUnloadGuard />
      {showChat ? <ChatHarness /> : null}
    </>
  );
}

beforeEach(async () => {
  vi.resetAllMocks();
  usePendingPageWork.setState({ owners: new Set() });
  recipientActors = actors;
  useComposerStore.setState({ ...useComposerStore.getInitialState() });
  useGroupStore.setState({
    selectedGroupId: "g-a",
    groups: [],
    groupDoc: null,
    groupSettings: null,
    groupContext: null,
    chatByGroup: {},
  });
  useUIStore.setState({ chatSessions: {}, busy: "", errorMsg: "" });
  useComposerStore.getState().switchGroup(null, "g-a");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<Harness />);
  });
});

const failed = { ok: false as const, error: { code: "NETWORK_ERROR", message: "disconnected" } };
function delayedSend() {
  let finish!: (value: typeof failed | { ok: true; result: object }) => void;
  vi.mocked(api.sendMessage).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  return finish;
}

it.each([
  ["succeeds", { ok: true as const, result: {} }],
  ["fails", failed],
])("reports a send in flight across a Group switch until it %s", async (_, result) => {
  vi.mocked(api.sendMessage).mockResolvedValue({ ok: true, result: {} });
  const finish = delayedSend();
  await act(async () => useComposerStore.getState().setComposerText("message A"));
  let pending!: Promise<void>;
  await act(async () => {
    pending = chat.sendMessage();
  });
  expect(chat.sendInFlight).toBe(true);

  await act(async () => {
    useGroupStore.setState({ selectedGroupId: "g-b" });
    useComposerStore.getState().switchGroup("g-a", "g-b");
    useComposerStore.getState().setComposerText("message B");
  });
  expect(chat.sendInFlight).toBe(true);
  await act(async () => chat.sendMessage());
  expect(api.sendMessage).toHaveBeenCalledTimes(1);
  expect(useComposerStore.getState().composerText).toBe("message B");

  await act(async () => {
    finish(result);
    await pending;
  });
  expect(chat.sendInFlight).toBe(false);
  expect(useComposerStore.getState().composerText).toBe("message B");
  await act(async () => chat.sendMessage());
  expect(api.sendMessage).toHaveBeenCalledTimes(2);
});

it("does not reuse an ID after an inactive Group's draft is edited and restored", async () => {
  vi.mocked(api.sendMessage).mockResolvedValue(failed);
  await act(async () => useComposerStore.getState().setComposerText("message A"));
  await act(async () => {
    await chat.sendMessage();
  });
  const firstId = vi.mocked(api.sendMessage).mock.calls[0][5];
  await act(async () => {
    useGroupStore.setState({ selectedGroupId: "g-b" });
    useComposerStore.getState().switchGroup("g-a", "g-b");
    useComposerStore
      .getState()
      .upsertDraft("g-a", (draft) => draft && { ...draft, composerText: "edited" });
    useComposerStore
      .getState()
      .upsertDraft("g-a", (draft) => draft && { ...draft, composerText: "message A" });
    useGroupStore.setState({ selectedGroupId: "g-a" });
    useComposerStore.getState().switchGroup("g-b", "g-a");
  });
  await act(async () => {
    await chat.sendMessage();
  });
  expect(vi.mocked(api.sendMessage).mock.calls[1][5]).not.toBe(firstId);
});

it("keeps unavailable recipients until the user removes them explicitly", async () => {
  await act(async () => {
    useComposerStore.getState().setToText("departed");
    useComposerStore.getState().setComposerText("private draft");
  });
  expect(chat.unavailableRecipients).toEqual(["departed"]);
  await act(async () => chat.toggleRecipient("peer-1"));
  expect(useComposerStore.getState().toText).toBe("departed, peer-1");
  await act(async () => chat.sendMessage());
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(useComposerStore.getState().composerText).toBe("private draft");
  await act(async () => chat.toggleRecipient("departed"));
  expect(chat.unavailableRecipients).toEqual([]);
  expect(useComposerStore.getState().toText).toBe("peer-1");
  vi.mocked(api.sendMessage).mockResolvedValueOnce({ ok: true, result: {} });
  await act(async () => chat.sendMessage());
  expect(api.sendMessage).toHaveBeenCalledOnce();
});

it("stops waiting for an upload, keeps a newer draft and retries the original with its ID", async () => {
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:upload");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  vi.mocked(api.sendMessage).mockImplementationOnce(
    (_group, _text, _to, _files, _mode, _id, _refs, signal) =>
      new Promise((resolve) => signal?.addEventListener("abort", () => resolve(failed))),
  );
  const file = new File(["original"], "original.txt");
  await act(async () => {
    useComposerStore.getState().setComposerText("original message");
    useComposerStore.getState().setComposerFiles([file]);
  });
  let pending!: Promise<void>;
  await act(async () => {
    pending = chat.sendMessage();
    await Promise.resolve();
  });
  expect(chat.uploadInFlight).toBe(true);
  const firstId = vi.mocked(api.sendMessage).mock.calls[0][5];
  await act(async () => useComposerStore.getState().setComposerText("new draft"));
  await act(async () => {
    chat.stopUploadWaiting();
    await pending;
  });
  expect(chat.uploadInFlight).toBe(false);
  expect(chat.sendInFlight).toBe(false);
  expect(useUIStore.getState().errorMsg).toBe("sendResultUnknown");
  expect(useComposerStore.getState().composerText).toBe("new draft");
  const saved = useComposerStore.getState().failedSendsByGroup["g-a"][0];
  expect(saved.id).toBe(firstId);
  expect(saved.composerFiles).toEqual([file]);

  await act(async () => useComposerStore.getState().clearComposer());
  await act(async () =>
    expect(useComposerStore.getState().restoreFailedSend("g-a", saved.id)).toBe(true),
  );
  vi.mocked(api.sendMessage).mockResolvedValueOnce({ ok: true, result: {} });
  await act(async () => chat.sendMessage());
  expect(vi.mocked(api.sendMessage).mock.calls[1][5]).toBe(firstId);
  vi.restoreAllMocks();
});

it("captures an ordinary send before a new draft is typed in the same turn", async () => {
  const finish = delayedSend();
  await act(async () => useComposerStore.getState().setComposerText("message A"));
  await act(async () => {
    const pending = chat.sendMessage();
    useComposerStore.getState().setComposerText("draft B");
    finish({ ok: true, result: {} });
    await pending;
  });
  expect(vi.mocked(api.sendMessage).mock.calls[0].slice(0, 2)).toEqual(["g-a", "message A"]);
  expect(useComposerStore.getState().composerText).toBe("draft B");
});

it("labels a thrown send error with its origin after a Group switch", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(api.sendMessage).mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
  await act(async () => useComposerStore.getState().setComposerText("message A"));
  let pending!: Promise<void>;
  await act(async () => {
    pending = chat.sendMessage();
    await Promise.resolve();
    useGroupStore.setState({ selectedGroupId: "g-b" });
    useComposerStore.getState().switchGroup("g-a", "g-b");
  });
  await act(async () => {
    reject(new Error("transport closed"));
    await pending;
  });
  expect(useUIStore.getState().errorMsg).toBe("g-a: transport closed");
  expect(useComposerStore.getState().failedSendsByGroup["g-a"][0].composerText).toBe("message A");
});

it("keeps a late failure after the chat component has unmounted", async () => {
  const finish = delayedSend();
  await act(async () => useComposerStore.getState().setComposerText("message A"));
  let pending!: Promise<void>;
  await act(async () => {
    pending = chat.sendMessage();
    await Promise.resolve();
  });
  await act(async () => {
    useComposerStore.getState().setComposerText("new draft B");
    useGroupStore.setState({ selectedGroupId: "g-b" });
    useComposerStore.getState().switchGroup("g-a", "g-b");
    root.unmount();
  });
  await act(async () => {
    finish(failed);
    await pending;
  });
  expect(useComposerStore.getState().drafts["g-a"]?.composerText).toBe("new draft B");
  expect(
    useComposerStore.getState().failedSendsByGroup["g-a"].map((item) => item.composerText),
  ).toEqual(["message A"]);
});

it("does not clear an origin-Group draft when a slash send succeeds after switching", async () => {
  const finish = delayedSend();
  await act(async () => useComposerStore.getState().setComposerText("/install example"));
  let pending!: Promise<void>;
  await act(async () => {
    pending = chat.sendMessage();
    await Promise.resolve();
  });
  expect(api.sendMessage).toHaveBeenCalledTimes(1);
  await act(async () => {
    useComposerStore.getState().setComposerText("new draft B");
    useGroupStore.setState({ selectedGroupId: "g-b" });
    useComposerStore.getState().switchGroup("g-a", "g-b");
  });
  await act(async () => {
    finish({ ok: true, result: {} });
    await pending;
  });
  expect(useComposerStore.getState().drafts["g-a"]?.composerText).toBe("new draft B");
});

it("does not clear another Group's draft when a dynamic tool succeeds", async () => {
  let finish!: (value: { ok: true; result: Record<string, unknown> }) => void;
  vi.mocked(api.useGroupCapability).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => useComposerStore.getState().setComposerText("/lookup example"));
  let pending!: Promise<void>;
  await act(async () => {
    pending = chat.sendMessage();
    await Promise.resolve();
  });
  expect(api.useGroupCapability).toHaveBeenCalledTimes(1);
  await act(async () => {
    useGroupStore.setState({ selectedGroupId: "g-b" });
    useComposerStore.getState().switchGroup("g-a", "g-b");
    useComposerStore.getState().setComposerText("other Group draft B");
  });
  await act(async () => {
    finish({ ok: true, result: {} });
    await pending;
  });
  expect(useComposerStore.getState().composerText).toBe("other Group draft B");
});

it("retains a failed dynamic command if its composer changed while it ran", async () => {
  let finish!: (value: typeof failed) => void;
  vi.mocked(api.useGroupCapability).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => useComposerStore.getState().setComposerText("/lookup example"));
  let pending!: Promise<void>;
  await act(async () => {
    pending = chat.sendMessage();
    await Promise.resolve();
  });
  await act(async () => useComposerStore.getState().setComposerText("new draft B"));
  await act(async () => {
    finish(failed);
    await pending;
  });
  expect(useComposerStore.getState().composerText).toBe("new draft B");
  expect(
    useComposerStore.getState().failedSendsByGroup["g-a"].map((item) => item.composerText),
  ).toEqual(["/lookup example"]);
});

it("labels a thrown dynamic tool error with its origin after a Group switch", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(api.useGroupCapability).mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
  await act(async () => useComposerStore.getState().setComposerText("/lookup example"));
  let pending!: Promise<void>;
  await act(async () => {
    pending = chat.sendMessage();
    await Promise.resolve();
    useGroupStore.setState({ selectedGroupId: "g-b" });
    useComposerStore.getState().switchGroup("g-a", "g-b");
  });
  await act(async () => {
    reject(new Error("transport closed"));
    await pending;
  });
  expect(useUIStore.getState().errorMsg).toBe("g-a: transport closed");
  expect(useComposerStore.getState().failedSendsByGroup["g-a"][0].composerText).toBe(
    "/lookup example",
  );
});

it("reuses the ID for an unchanged failed slash message", async () => {
  vi.mocked(api.sendMessage).mockResolvedValue(failed);
  await act(async () => useComposerStore.getState().setComposerText("/install example"));
  await act(async () => {
    await chat.sendMessage();
  });
  expect(useComposerStore.getState().composerText).toBe("/install example");
  await act(async () => {
    await chat.sendMessage();
  });
  const ids = vi.mocked(api.sendMessage).mock.calls.map((args) => args[5]);
  expect(ids[0]).toMatch(/^local_/);
  expect(ids[1]).toBe(ids[0]);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

it("sends composer files to another Group instead of refusing them", async () => {
  vi.mocked(api.sendCrossGroupMessage).mockResolvedValue({ ok: true, result: {} });
  const file = new File(["png"], "chart.png", { type: "image/png" });
  await act(async () => {
    useComposerStore.getState().setDestGroupId("g-b");
    useComposerStore.getState().setComposerText("see chart");
    useComposerStore.getState().setComposerFiles([file]);
  });

  await act(async () => {
    await chat.sendMessage();
  });

  expect(useUIStore.getState().errorMsg).toBe("");
  expect(api.sendCrossGroupMessage).toHaveBeenCalledTimes(1);
  const [source, destination, text, , , files] = vi.mocked(api.sendCrossGroupMessage).mock.calls[0];
  expect([source, destination, text]).toEqual(["g-a", "g-b", "see chart"]);
  expect(files).toEqual([file]);
});

it("keeps a cross-Group reply's actual destination after recovery and editing", async () => {
  vi.mocked(api.sendCrossGroupMessage)
    .mockResolvedValueOnce(failed)
    .mockResolvedValueOnce({ ok: true, result: {} });
  await act(async () => {
    useComposerStore
      .getState()
      .setReplyTarget({
        eventId: "source-event",
        by: "user",
        text: "original question",
        remoteDstGroupId: "g-b",
        remoteDstTo: ["peer-1"],
      });
    useComposerStore.getState().setComposerText("original answer");
  });
  await act(async () => {
    await chat.sendMessage();
  });
  expect(useComposerStore.getState().replyTarget?.remoteDstGroupId).toBe("g-b");
  await act(async () => {
    // The real textarea's hash-routing handler pins this field to the source Group.
    useComposerStore.getState().setDestGroupId("g-a");
    useComposerStore.getState().setComposerText("edited answer");
  });
  await act(async () => {
    await chat.sendMessage();
  });
  const calls = vi.mocked(api.sendCrossGroupMessage).mock.calls;
  expect(calls.map((args) => [args[0], args[1], args[3]])).toEqual([
    ["g-a", "g-b", ["peer-1"]],
    ["g-a", "g-b", ["peer-1"]],
  ]);
  expect(calls[1][6]).toMatchObject({ replyTo: "source-event", quoteText: "original question" });
  expect(api.sendMessage).not.toHaveBeenCalled();
});
