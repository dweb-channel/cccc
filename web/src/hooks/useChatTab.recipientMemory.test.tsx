// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as api from "../services/api";
import { useComposerStore, useGroupStore, useUIStore } from "../stores";
import { useChatTab } from "./useChatTab";
import type { Actor } from "../types";

vi.mock("../services/api", () => ({
  sendMessage: vi.fn(),
  sendCrossGroupMessage: vi.fn(),
  replyMessage: vi.fn(),
}));
vi.mock("./useSlashCommandState", () => ({
  useSlashCommandState: () => ({ items: [], loading: false }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const actors = ["peer-1", "peer-2"].map(
  (id) => ({ id, runtime: "custom", role: "peer", enabled: false }) as Actor,
);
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

beforeEach(async () => {
  vi.clearAllMocks();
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
  useComposerStore.getState().setToText("peer-1");
  useComposerStore.getState().setComposerText("first message");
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
  useUIStore.getState().dismissError();
});

describe("composer recipient isolation through actual send callbacks", () => {
  it("keeps a rejected Chet selector and shows the host's ambiguity error", async () => {
    vi.mocked(api.sendMessage).mockResolvedValue({
      ok: false,
      error: { code: "invalid_recipient", message: "Chet conflicts with member chet" },
    });
    await act(async () => chat.toggleRecipient("@chet"));
    await act(async () => chat.sendMessage());
    expect(vi.mocked(api.sendMessage).mock.calls[0][2]).toEqual(["@chet"]);
    expect(useUIStore.getState().errorMsg).toContain("Chet conflicts with member chet");
    expect(useComposerStore.getState()).toMatchObject({
      toText: "@chet",
      composerText: "first message",
    });
  });

  it("does not turn a stale cross-Group Chet target into the default recipient", async () => {
    vi.mocked(api.sendCrossGroupMessage).mockResolvedValue({
      ok: false,
      error: { code: "chet_cross_group_unsupported", message: "Address Chet in this Group" },
    });
    await act(async () => {
      useComposerStore.getState().setDestGroupId("g-b");
      useComposerStore.getState().setToText("@chet");
    });
    expect(chat.toTokens).toEqual(["@chet"]);
    await act(async () => chat.sendMessage());
    expect(vi.mocked(api.sendMessage)).not.toHaveBeenCalled();
    expect(vi.mocked(api.sendCrossGroupMessage).mock.calls[0].slice(0, 4)).toEqual([
      "g-a",
      "g-b",
      "first message",
      ["@chet"],
    ]);
    expect(useUIStore.getState().errorMsg).toContain("Address Chet in this Group");
  });
});
